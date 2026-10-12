"""Synthetic participants, written exactly as the study app and log server write real ones.

Every session follows the real counterbalanced plan (`design.generate_session_plan`, identical to
protocol.ts), logs the ARCHITECTURE §10 events in the order the runner logs them, and is stored
through a twin of the server's `LogStore.save` (server/fewkey_server/logs.py):

    <out>/<participantId>/S<session>/<YYYYmmdd-HHMMSS-ffffff>[.n]_<kind>[_<name>].json
    = {participantId, session, kind, name, savedAt, payload}

with one `trial` upload per trial (TrialLogPayload) and one `session` upload per session
(SessionLogPayload). Trial metrics are computed before `trial_end` is logged, as the runner does.

Generative assumptions (the effects the analysis should recover; see TrialSimulator for the
trial-level mechanics):

* Speed: mouse > head > gaze. Movement follows Fitts' law per channel; gaze saccades are fast but
  reading a candidate costs a look away from the keys.
* Pointing errors: each selection hits its key's hit rect with probability
  erf(w/(2√2σ))·erf(h/(2√2σ)); misses become aborted dwells or neighbour selections. σ is the
  participant's per-axis pointing SD for the channel (mouse ≈ 0.25°, head ≈ 0.9°, gaze ≈ 2.4°), so
  gaze loses most on the small K=8 keys and favours K=3, while the mouse favours K=8 (fewest
  Next presses, shortest key labels to scan, fewest candidates to read).
* Decoders: the intended word's rank follows the offline top-1 rate and mean rank per layout ×
  decoder (analysis/out/offline_sim.csv when present), so the LLM saves the most Next presses at K=3.
* Learning: times shrink within a channel (1 + 0.3·e^(−n/10)) and by 12% in session 2.
* Workload (RTLX) follows the error rate and speed of the cell, not K itself (hypothesis H4).
* Imperfections for the loader to handle: experimenter skips (the partial trial is closed and
  uploaded) and mid-trial recalibrations (the attempt is aborted without `trial_end` and the trial
  repeated as attempt 2, as web/src/study/runner/session.ts does); pauses (`pause_p`: the
  experimenter, a fullscreen exit or a blocked Back navigation, mostly during typing and sometimes
  at the Start target, outside the trial window), and long tracking losses that trip the watchdog's
  automatic `tracking_lost` pause; LLM server outages (`fallback_trial_p`: a run of decodes that fall
  back to n-gram ranking); short tracking-loss episodes (blinks); duplicate trial uploads (upload
  retries); and the last participant's final session ends after its second block without a
  session upload.

`generate_study` is deterministic for a given SynthConfig (participant i's stream depends only on
the seed and i). It also writes `synth_truth.csv` with each participant's true parameters.
"""

import json
import math
import re
import shutil
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pandas as pd

from .design import (
    DEFAULT_DISPLAY,
    DEFAULT_LAYOUT,
    DEFAULT_VIEWPORT,
    LAYOUTS,
    TLX_KEYS,
    Display,
    dwell_config,
    generate_session_plan,
    px_to_deg,
    screen_geometry,
)
from .metrics import TRIAL_METRIC_FIELDS, compute_trial_metrics
from .offline import decoder_accuracy, read_offline_sim
from .paths import OFFLINE_SIM_CSV, PHRASES_JSON
from .synth_trial import ChannelModel, DecoderModel, TrialContext, TrialSimulator

APP_VERSION = "synthetic"
USER_AGENT = "fewkey_analysis.synth"
TRUTH_FILE = "synth_truth.csv"

CHANNEL_MODELS: dict[str, ChannelModel] = {
    "mouse": ChannelModel(
        move_a=0.20, move_b=0.06, sigma_deg=0.25, sigma_spread=0.20, blink_rate_hz=0.0, blink_ms=(0, 0),
        long_loss_p=0.0, check_s=0.0, jitter_frac=0.3, raw_noise_px=0.5,
    ),
    "head": ChannelModel(
        move_a=0.40, move_b=0.22, sigma_deg=0.90, sigma_spread=0.30, blink_rate_hz=0.02, blink_ms=(150, 600),
        long_loss_p=0.01, check_s=0.0, jitter_frac=0.3, raw_noise_px=6.0,
    ),
    # Saccades are fast and nearly independent of distance (small b); blinks pause the dwell, and
    # reading the candidate means looking away from the keys.
    "gaze": ChannelModel(
        move_a=0.30, move_b=0.03, sigma_deg=2.40, sigma_spread=0.25, blink_rate_hz=0.25, blink_ms=(100, 350),
        long_loss_p=0.03, check_s=0.40, jitter_frac=0.4, raw_noise_px=25.0,
    ),
}  # fmt: skip
# Mean number of further exact-code candidates beyond the intended word's rank, per K.
EXTRA_CANDIDATES = {3: 6.0, 5: 2.0, 8: 0.7}
# Channel-specific workload profile (added to every participant's base load), per subscale.
TLX_PROFILE = {
    "mouse": {"mental": 0, "physical": -10, "temporal": 0, "performance": 0, "effort": -5, "frustration": -5},
    "head": {"mental": 5, "physical": 20, "temporal": 5, "performance": 5, "effort": 15, "frustration": 5},
    "gaze": {"mental": 15, "physical": 0, "temporal": 10, "performance": 10, "effort": 15, "frustration": 15},
}
TZ = timezone(timedelta(hours=-4))  # the study site (Stony Brook, EDT)
# Pauses besides the watchdog's `tracking_lost` (session.ts PauseReason), with their shares.
PAUSE_REASONS = {"experimenter": 0.6, "fullscreen_exit": 0.3, "navigation": 0.1}
GATE_PAUSE_SHARE = 0.25


@dataclass(frozen=True)
class SynthConfig:
    participants: int = 12
    sessions: int = 2
    seed: int = 518
    # Pointer samples per second. The app logs every sample (~30 Hz); 5 Hz keeps synthetic sets
    # small without changing any metric definition.
    pointer_hz: float = 5.0
    start: datetime = datetime(2026, 10, 12, 10, 0, tzinfo=TZ)
    session_gap_days: int = 3
    session2_time_factor: float = 0.88
    session2_sigma_factor: float = 0.95
    skip_p: float = 0.005
    recalibrate_p: float = 0.005
    # Per trial attempt: a pause (PAUSE_REASONS) and its resume; a quarter of them at the Start
    # target, before `trial_start`, where they do not touch the trial.
    pause_p: float = 0.01
    # Per LLM trial attempt: a decoder-server outage during which 1–8 decodes fall back.
    fallback_trial_p: float = 0.02
    duplicate_upload_p: float = 0.01
    truncate_last_session: bool = True
    viewport: tuple[int, int] = DEFAULT_VIEWPORT
    display: Display = DEFAULT_DISPLAY
    phrases_json: Path = PHRASES_JSON
    offline_sim_csv: Path = OFFLINE_SIM_CSV
    channel_models: dict[str, ChannelModel] = field(default_factory=lambda: dict(CHANNEL_MODELS))


@dataclass
class Participant:
    pid: str
    number: int
    speed: float
    sigma_deg: dict[str, float]
    notice_now: float
    notice_end: float
    tlx_offset: float
    # Trials typed so far per channel (drives within-channel learning across sessions).
    practice: dict[str, int] = field(default_factory=dict)


# ---------------------------------------------------------------------------
# Storage: twin of server/fewkey_server/logs.py LogStore.save
# ---------------------------------------------------------------------------

_UNSAFE_ID = re.compile(r"[^A-Za-z0-9_-]+")
_UPLOAD_UNSAFE = re.compile(r"[^A-Za-z0-9_-]")


def _sanitize(value: str) -> str:
    return _UNSAFE_ID.sub("_", value.strip()).strip("_-")[:64]


def upload_name(raw: str) -> str:
    """logger.ts uploadName: [A-Za-z0-9_-] only, at most 64 characters."""
    return _UPLOAD_UNSAFE.sub("-", raw)[:64]


def trial_upload_name(payload: dict) -> str:
    """logger.ts trialUploadName."""
    c, trial = payload["condition"], payload["trial"]
    return upload_name(
        f"t{trial['index']:03d}_b{payload['blockIndex']}c{payload['conditionIndex']}_"
        f"{c['channel']}-k{c['keys']}-{c['decoder']}" + ("_practice" if trial["practice"] else "")
    )


def json_safe(value):
    """NaN/inf -> None, recursively (JSON.stringify writes NaN as null; the server rejects NaN)."""
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if isinstance(value, dict):
        return {k: json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_safe(v) for v in value]
    return value


class LogWriter:
    """Writes uploads in the server's on-disk format."""

    def __init__(self, root: Path):
        self.root = Path(root)

    def save(self, participant_id: str, session: int, kind: str, name: str, payload: dict, now: datetime) -> Path:
        pid, name_s = _sanitize(participant_id), _sanitize(name)
        record = {
            "participantId": pid,
            "session": session,
            "kind": kind,
            "name": name_s or None,
            "savedAt": now.isoformat(),
            "payload": json_safe(payload),
        }
        directory = self.root / pid / f"S{session}"
        directory.mkdir(parents=True, exist_ok=True)
        stamp, suffix = f"{now:%Y%m%d-%H%M%S-%f}", f"_{kind}" + (f"_{name_s}" if name_s else "")
        path = directory / f"{stamp}{suffix}.json"
        counter = 1
        while path.exists():
            path = directory / f"{stamp}.{counter}{suffix}.json"
            counter += 1
        path.write_text(json.dumps(record, separators=(",", ":"), allow_nan=False), encoding="utf-8")
        return path


# ---------------------------------------------------------------------------
# Participants, calibration and workload
# ---------------------------------------------------------------------------


def make_participant(rng: np.random.Generator, number: int, cfg: SynthConfig) -> Participant:
    return Participant(
        pid=f"P{number:02d}",
        number=number,
        speed=float(rng.lognormal(0.0, 0.12)),
        sigma_deg={
            ch: float(m.sigma_deg * rng.lognormal(0.0, m.sigma_spread)) for ch, m in cfg.channel_models.items()
        },
        notice_now=float(np.clip(rng.normal(0.75, 0.08), 0.4, 0.95)),
        notice_end=float(np.clip(rng.normal(0.9, 0.04), 0.7, 0.99)),
        tlx_offset=float(rng.normal(0.0, 8.0)),
    )


def validation_report(
    rng: np.random.Generator, channel: str, sigma_deg: float, cfg: SynthConfig
) -> dict:
    """A `ValidationReport` (types.ts) as buildValidationReport computes it (calibrationMath.ts).

    The true per-axis σ is split into a per-point bias (accuracy) and sample noise (precision),
    with σ² = bias² + noise² per axis.
    """
    w, h = cfg.viewport
    px_per_deg = 1.0 / float(px_to_deg(1.0, cfg.display))
    noise = 0.45 * sigma_deg * px_per_deg
    bias_sd = math.sqrt(1 - 0.45**2) * sigma_deg * px_per_deg
    targets = [(0.5 * w, 0.5 * h), (0.25 * w, 0.25 * h), (0.75 * w, 0.25 * h), (0.25 * w, 0.75 * h), (0.75 * w, 0.75 * h)]
    points = []
    for tx, ty in targets:
        n = 30 if channel == "head" else int(rng.integers(18, 31))
        samples = np.array([tx, ty]) + rng.normal(0, bias_sd, 2) + rng.normal(0, noise, (n, 2))
        mx, my = samples.mean(axis=0)
        sd = math.sqrt(float(((samples - [mx, my]) ** 2).sum(axis=1).mean()))
        points.append(
            {
                "target": {"x": tx, "y": ty},
                "mean": {"x": float(mx), "y": float(my)},
                "n": n,
                "errPx": math.hypot(mx - tx, my - ty),
                "sdPx": sd,
            }
        )
    errs = [p["errPx"] for p in points]
    mean_err, mean_sd = float(np.mean(errs)), float(np.mean([p["sdPx"] for p in points]))
    return {
        "channel": channel,
        "points": points,
        "meanErrPx": mean_err,
        "medianErrPx": float(np.median(errs)),
        "meanSdPx": mean_sd,
        "meanErrDeg": float(px_to_deg(mean_err, cfg.display)),
        "meanSdDeg": float(px_to_deg(mean_sd, cfg.display)),
    }


def calibration_events(
    rng: np.random.Generator, channel: str, sigma_deg: float, accept_px: float, cfg: SynthConfig
) -> tuple[list[tuple[float, str, dict]], float]:
    """Calibrate + validate, retried up to twice on a failed validation (the experimenter accepts
    the third attempt). Returns ((delay s, type, fields) events, the true σ of the final attempt)."""
    events: list[tuple[float, str, dict]] = []
    attempt = 0
    while True:
        sigma = sigma_deg * float(rng.lognormal(0.0, 0.15))
        summary = (
            {"method": "affine-least-squares", "points": 9, "rmsePx": round(float(rng.uniform(15, 40)), 1)}
            if channel == "head"
            else {"method": "webeyetrack-adapt", "points": 9, "stepsInner": 10, "innerLR": 1e-4}
        )
        events.append((float(rng.uniform(18, 30)), "calibration", {"channel": channel, "ok": True, "summary": summary}))
        report = validation_report(rng, channel, sigma, cfg)
        passed = report["meanErrPx"] < accept_px
        accepted = passed or attempt == 2
        fields = {"channel": channel, "report": report, "accepted": accepted}
        if accepted and not passed:
            fields["override"] = True  # the experimenter accepts after the retry limit
        events.append((float(rng.uniform(8, 12)), "validation", fields))
        if accepted:
            return events, sigma
        attempt += 1


def snap_tlx(value: float) -> int:
    """tlx.ts snapTlxRating: nearest multiple of 5 in 0..100."""
    return int(min(100, max(0, round(value / 5) * 5)))


def tlx_event(rng: np.random.Generator, p: Participant, plan_cell: dict, block: int, cond: int, results: list[dict]) -> dict:
    """NASA-TLX ratings driven by the cell's errors and speed (not by K)."""
    channel = plan_cell["condition"]["channel"]
    err = float(np.nanmean([r["keyErrorRate"] for r in results])) if results else 0.0
    msd = float(np.mean([r["msdErrorRate"] for r in results])) if results else 0.0
    wpm = float(np.mean([r["wpm"] for r in results])) if results else 5.0
    err = 0.0 if math.isnan(err) else err
    load = 30 + p.tlx_offset + 150 * err + 0.5 * msd - 2.5 * (wpm - 6)
    ratings = {k: snap_tlx(load + TLX_PROFILE[channel][k] + rng.normal(0, 7)) for k in TLX_KEYS}
    return {
        "blockIndex": block,
        "conditionIndex": cond,
        "condition": plan_cell["condition"],
        "ratings": ratings,
        "rtlx": sum(ratings.values()) / len(TLX_KEYS),
    }


# ---------------------------------------------------------------------------
# Sessions
# ---------------------------------------------------------------------------


class SessionGenerator:
    """Runs one session of one participant and writes its uploads."""

    def __init__(
        self,
        cfg: SynthConfig,
        participant: Participant,
        session: int,
        eligible: list[str],
        decoders: dict[tuple[str, str], DecoderModel],
        writer: LogWriter,
        rng: np.random.Generator,
    ):
        self.cfg, self.p, self.session = cfg, participant, session
        self.decoders, self.writer, self.rng = decoders, writer, rng
        self.plan = generate_session_plan(participant.pid, participant.number, session, eligible)
        self.wall0 = cfg.start + timedelta(days=participant.number - 1 + (session - 1) * cfg.session_gap_days)
        self.session_id = f"{participant.pid}-S{session}-{self.wall0:%Y%m%dT%H%M%S}"
        self.events: list[dict] = []
        self.t = self.started = float(rng.uniform(1200, 2500))  # performance.now() at session_start
        self.dwell = dwell_config(cfg.display)
        self.counts = {"completed": 0, "skipped": 0, "aborted": 0, "testCompleted": 0}

    def log(self, type_: str, **data) -> dict:
        event = {"t": round(self.t, 1), "type": type_, **data}
        self.events.append(event)
        return event

    def wall(self, t: float) -> datetime:
        return self.wall0 + timedelta(milliseconds=t)

    def run(self, truncate_after_block: int | None = None) -> None:
        """Generate the session and write its uploads. With `truncate_after_block`, the session
        stops after that block's last trial, as if the tab had crashed."""
        cfg, rng, p = self.cfg, self.rng, self.p
        w, h = cfg.viewport
        display = {"pxPerCm": cfg.display.px_per_cm, "viewingDistanceCm": cfg.display.viewing_distance_cm}
        # A subset of the runner's settings (runner/setup.ts studySettings), plus the generator's.
        settings = {
            "synthetic": True,
            "generator": "fewkey_analysis.synth",
            "seed": cfg.seed,
            "pointerHz": cfg.pointer_hz,
            "display": display,
            "controlsPosition": "bottom",
            "driftThresholdDeg": 1.5,
            "protocol": {
                "practicePerCell": 1,
                "testPerCell": 2,
                "warmupPerBlock": 1,
                "tlx": "cell",
                "layoutIds": {str(k): v for k, v in DEFAULT_LAYOUT.items()},
                "dwellMsByChannel": {ch: self.dwell["dwellMs"] for ch in cfg.channel_models},
            },
            "testMode": False,
        }
        self.log(
            "session_start",
            sessionId=self.session_id,
            participantId=p.pid,
            participantNumber=p.number,
            session=self.session,
            wall=self.wall(self.t).isoformat(),
            appVersion=APP_VERSION,
            userAgent=USER_AGENT,
            viewport={"w": w, "h": h},
            display=display,
            settings=settings,
            plan=self.plan,
        )
        time_factor = p.speed * (cfg.session2_time_factor if self.session >= 2 else 1.0)
        for b, block in enumerate(self.plan["blocks"]):
            channel = block["channel"]
            model = cfg.channel_models[channel]
            if b > 0:
                self.t += float(rng.uniform(180, 300)) * 1000  # break between blocks
            self.log("block_start", blockIndex=b, channel=channel)
            self.t += 800
            self.log("source_info", channel=channel, info=self._source_info(channel), sourceKind=channel)
            base_sigma = p.sigma_deg[channel] * (cfg.session2_sigma_factor if self.session >= 2 else 1.0)
            sigma = base_sigma
            if channel != "mouse":
                accept_px = screen_geometry(w, h, 3).min_control_side_px / 3
                events, sigma = calibration_events(rng, channel, base_sigma, accept_px, cfg)
                for delay, type_, data in events:
                    self.t += delay * 1000
                    self.log(type_, **data)
            for c, cell in enumerate(block["conditions"]):
                cond = cell["condition"]
                geometry = screen_geometry(w, h, cond["keys"])
                groups = LAYOUTS[cond["layoutId"]]
                self.t += float(rng.uniform(4, 8)) * 1000  # condition intro card
                self.log(
                    "condition_start",
                    blockIndex=b,
                    conditionIndex=c,
                    condition=cond,
                    decoderLabel=cell["decoderLabel"],
                    layout={"id": cond["layoutId"], "groups": list(groups)},
                    dwell=self.dwell,
                    geometry=geometry.summary(cfg.display),
                )
                results = []
                for trial in cell["trials"]:
                    n_done = p.practice.get(channel, 0)
                    factor = time_factor * (1 + 0.3 * math.exp(-n_done / 10))
                    metrics, new_sigma = self._trial(b, c, cell, trial, geometry, groups, model, sigma, base_sigma, factor)
                    sigma = new_sigma
                    p.practice[channel] = n_done + 1
                    if not trial["practice"]:
                        results.append(metrics)
                if truncate_after_block is not None and b == truncate_after_block and c == len(block["conditions"]) - 1:
                    return  # the tab crashed: no TLX, no session_end, no session upload
                if cell["tlx"]:
                    self.t += float(rng.uniform(30, 60)) * 1000
                    self.log("tlx", **tlx_event(rng, p, cell, b, c, results))
        self.t += 2000
        cells = [cond for block in self.plan["blocks"] for cond in block["conditions"]]
        n_test = sum(not t["practice"] for cond in cells for t in cond["trials"])
        self.log(
            "session_end",
            summary={
                "endedEarly": False,
                "trials": {"planned": sum(len(cond["trials"]) for cond in cells), "completed": self.counts["completed"],
                           "skipped": self.counts["skipped"], "aborted": self.counts["aborted"]},
                "testTrials": {"planned": n_test, "completed": self.counts["testCompleted"]},
                "durationMin": round((self.t - self.started) / 60000, 1),
            },
        )  # fmt: skip
        payload = {
            "sessionId": self.session_id,
            "participantId": p.pid,
            "participantNumber": p.number,
            "session": self.session,
            "appVersion": APP_VERSION,
            "display": display,
            "settings": settings,
            "plan": self.plan,
            "events": self.events,
        }
        self.writer.save(p.pid, self.session, "session", upload_name(self.session_id), payload, self.wall(self.t + 300))

    def _source_info(self, channel: str) -> dict:
        if channel == "mouse":
            return {"kind": "mouse"}
        if channel == "head":
            return {"kind": "head", "delegate": "GPU", "fps": round(float(self.rng.uniform(28, 31)), 1)}
        return {"kind": "gaze", "tracker": "webeyetrack", "fps": round(float(self.rng.uniform(24, 30)), 1)}

    def _interruption(self, trial: dict, channel: str, where: dict) -> tuple[str | None, list]:
        """Whether the experimenter interrupts this trial: ('skip' | 'recalibrate' | None, events).

        As in the runner (web/src/study/runner/session.ts): both come from the pause menu; a skip
        closes and uploads the partial trial, a recalibration aborts it (no `trial_end`, no upload),
        runs the channel setup again and repeats the same trial as attempt 2.
        """
        rng, cfg = self.rng, self.cfg
        if not trial["practice"] and rng.random() < cfg.skip_p:
            kind = "skip"
        elif channel != "mouse" and rng.random() < cfg.recalibrate_p:
            kind = "recalibrate"
        else:
            return None, []
        last = "skip_trial" if kind == "skip" else "recalibrate"
        return kind, [(1.0, "pause", {"reason": "experimenter", **where}), (2.0, last, {"reason": "experimenter", **where})]

    def _pause_plan(self) -> tuple[str, tuple[int, str, float]] | None:
        """Whether this attempt is paused: (phase 'gate' | 'typing', (after n selections, reason,
        seconds)). A gate pause happens on the Start target, before `trial_start`."""
        rng = self.rng
        if rng.random() >= self.cfg.pause_p:
            return None
        phase = "gate" if rng.random() < GATE_PAUSE_SHARE else "typing"
        reason = str(rng.choice(list(PAUSE_REASONS), p=list(PAUSE_REASONS.values())))
        return phase, (int(rng.integers(1, 12)), reason, float(rng.uniform(5, 60)))

    def _outage(self, cond: dict) -> tuple[int, int] | None:
        """An LLM server outage in this attempt: (first decode, number of decodes that fall back)."""
        if cond["decoder"] != "llm" or self.rng.random() >= self.cfg.fallback_trial_p:
            return None
        return int(self.rng.integers(0, 20)), int(self.rng.integers(1, 9))

    def _trial(self, b, c, cell, trial, geometry, groups, model, sigma, base_sigma, factor) -> tuple[dict, float]:
        """One trial (Start target, drift, trial events, metrics, trial_end, upload), including an
        aborted first attempt when the experimenter recalibrates. Returns (metrics, σ afterwards)."""
        cfg, rng, p = self.cfg, self.rng, self.p
        cond = cell["condition"]
        channel = cond["channel"]
        px_per_deg = 1.0 / float(px_to_deg(1.0, cfg.display))
        where = {"step": "trial", "blockIndex": b, "conditionIndex": c, "trialIndex": trial["index"], "phase": "typing"}
        interruption, stop_events = self._interruption(trial, channel, where)
        attempt = 1
        while True:
            pause, outage = self._pause_plan(), self._outage(cond)
            if pause is not None and pause[0] == "gate":
                # Paused on the Start target: outside the trial window, so the trial is not affected.
                _, (_, reason, seconds) = pause
                gate = {**where, "phase": "gate"}
                self.t += float(rng.uniform(0.5, 1.5)) * 1000
                self.log("pause", reason=reason, **gate)
                self.t += seconds * 1000
                self.log("resume", **gate)
                pause = None
            self.t += float(rng.uniform(1.5, 3.0)) * 1000  # the centred Start target
            spread = 0.4 * sigma * px_per_deg if channel != "mouse" else 15.0  # where the pointer rests on it
            dx, dy = rng.normal(0, spread, 2)
            dist_deg = float(px_to_deg(math.hypot(dx, dy), cfg.display))
            applied = channel != "mouse" and dist_deg > 1.5
            self.log("drift", dx=round(float(dx), 1), dy=round(float(dy), 1), distDeg=dist_deg, applied=applied)
            start = self.log("trial_start", trial=trial, blockIndex=b, conditionIndex=c, condition=cond, attempt=attempt)
            ctx = TrialContext(
                rng=rng,
                channel=channel,
                channel_model=model,
                sigma_deg=sigma,
                geometry=geometry,
                display=cfg.display,
                viewport=cfg.viewport,
                groups=groups,
                decoder=cond["decoder"],
                decoder_model=self.decoders[(cond["layoutId"], cond["decoder"])],
                phrase=trial["phrase"],
                t0=self.t,
                time_factor=factor,
                notice_now=p.notice_now,
                notice_end=p.notice_end,
                dwell=self.dwell,
                pointer_hz=cfg.pointer_hz,
                stop_after=int(rng.integers(3, 15)) if interruption else None,
                stop_events=stop_events,
                where=where,
                pause=pause[1] if pause is not None else None,
                outage=outage,
            )
            trial_events = TrialSimulator(ctx).run()
            self.events.extend(trial_events)
            self.t = trial_events[-1]["t"] if trial_events else self.t
            if interruption != "recalibrate":
                break
            # Aborted attempt: channel setup again, then the same trial from the Start target.
            accept_px = geometry.min_control_side_px / 3
            setup, sigma = calibration_events(rng, channel, base_sigma, accept_px, cfg)
            for delay, type_, data in setup:
                self.t += delay * 1000
                self.log(type_, **data)
            interruption, stop_events, attempt = None, [], attempt + 1
        window = [start, *trial_events]
        full = compute_trial_metrics(trial["phrase"], window, groups)
        metrics = {k: full[k] for k in TRIAL_METRIC_FIELDS}
        self.t += 10
        end = self.log("trial_end", trial=trial, metrics=metrics)
        payload = {
            "sessionId": self.session_id,
            "participantId": p.pid,
            "session": self.session,
            "blockIndex": b,
            "conditionIndex": c,
            "condition": cond,
            "decoderLabel": cell["decoderLabel"],
            "trial": trial,
            "events": [*window, end],
            "metrics": metrics,
        }
        saved = self.wall(self.t + float(rng.uniform(30, 150)))
        name = trial_upload_name(payload)
        self.writer.save(p.pid, self.session, "trial", name, payload, saved)
        if rng.random() < cfg.duplicate_upload_p:  # a retried upload that had in fact arrived
            self.writer.save(p.pid, self.session, "trial", name, payload, saved + timedelta(seconds=float(rng.uniform(2, 30))))
        self.counts["skipped" if interruption == "skip" else "completed"] += 1
        self.counts["aborted"] += attempt - 1
        if not trial["practice"] and interruption != "skip":
            self.counts["testCompleted"] += 1
        return metrics, sigma


# ---------------------------------------------------------------------------
# Study
# ---------------------------------------------------------------------------


def decoder_models(cfg: SynthConfig) -> dict[tuple[str, str], DecoderModel]:
    accuracy = decoder_accuracy(read_offline_sim(cfg.offline_sim_csv))
    return {
        (layout, decoder): DecoderModel(top1, mean_rank, EXTRA_CANDIDATES[len(LAYOUTS[layout])])
        for (layout, decoder), (top1, mean_rank) in accuracy.items()
    }


def load_eligible_phrases(path: Path) -> list[str]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    return list(data["eligible"])


def prepare_output(out_dir: Path, overwrite: bool) -> None:
    """Create `out_dir`; an existing non-empty one is replaced only if synth wrote it."""
    out_dir = Path(out_dir)
    if out_dir.exists() and any(out_dir.iterdir()):
        if not overwrite:
            raise FileExistsError(f"{out_dir} is not empty (pass overwrite=True / --overwrite to replace it)")
        if not (out_dir / TRUTH_FILE).is_file():
            raise FileExistsError(f"{out_dir} was not written by the synthetic generator; refusing to replace it")
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)


def generate_study(out_dir: Path, cfg: SynthConfig = SynthConfig(), *, overwrite: bool = False) -> pd.DataFrame:
    """Write a synthetic study to `out_dir`; returns the participants' true parameters."""
    prepare_output(out_dir, overwrite)
    eligible = load_eligible_phrases(cfg.phrases_json)
    decoders = decoder_models(cfg)
    writer = LogWriter(out_dir)
    seeds = np.random.SeedSequence(cfg.seed).spawn(cfg.participants)
    truth = []
    for i in range(cfg.participants):
        rng = np.random.default_rng(seeds[i])
        participant = make_participant(rng, i + 1, cfg)
        last = i == cfg.participants - 1
        for session in range(1, cfg.sessions + 1):
            truncate = 1 if (cfg.truncate_last_session and last and session == cfg.sessions) else None
            SessionGenerator(cfg, participant, session, eligible, decoders, writer, rng).run(truncate)
        truth += [
            {
                "participant": participant.pid,
                "channel": ch,
                "sigmaDeg": s,
                "speed": participant.speed,
                "noticeNow": participant.notice_now,
                "noticeEnd": participant.notice_end,
                "tlxOffset": participant.tlx_offset,
            }
            for ch, s in participant.sigma_deg.items()
        ]
    frame = pd.DataFrame(truth)
    frame.to_csv(Path(out_dir) / TRUTH_FILE, index=False)
    return frame
