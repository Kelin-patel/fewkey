"""Log directory -> analysis tables.

Input: the files the log server writes (server/fewkey_server/logs.py),

    <logs>/<participantId>/S<session>/<YYYYmmdd-HHMMSS-ffffff>[.n]_<kind>[_<name>].json
    = {participantId, session, kind, name, savedAt, payload}

with kind "trial" (TrialLogPayload) or "session" (SessionLogPayload); a bare SessionLogPayload
(the app's "Export JSON" fallback) is accepted too. File and directory names are ignored: the
payload's participantId, session and trial.index are authoritative.

Rules:
* Participants are grouped case-insensitively (P07 and p07 are one participant).
* A trial uploaded more than once (upload retries) is de-duplicated by (participant, session,
  trial.index), keeping the latest `savedAt` (on a tie, the file with the higher `.n` collision
  suffix, which the server wrote later); a session upload is de-duplicated by sessionId.
* Partial data is used as far as it goes: a trial without an upload is rebuilt from the session
  log (its `trial_start` … `trial_end` window); a session without a session upload keeps its
  trials, with layout and geometry from the condition and validation from the participant's other
  sessions.
* Nothing is dropped here. Every trial stays in `trials`, with explicit exclusion flags
  (`mark_exclusions` applying EXCLUSION_RULES, STUDY_PROTOCOL §7), and every file is listed in
  `files` with its fate.
* A recalibration in the middle of a trial aborts that attempt (no `trial_end`, no upload) and the
  runner re-runs the same TrialSpec as `trial_start.attempt` 2, 3, …: the aborted attempt is a row of
  its own (`source` "aborted attempt", trial_id suffix `|a<attempt>`, excluded as "recalibrated"),
  the re-run is an ordinary trial row and counts like any other.

Metrics in `trials` are recomputed from the events (metrics.compute_trial_metrics); the values the
app logged are kept in `logged` for the cross-check.
"""

import json
import math
import re
from collections import Counter
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

from .design import (
    DEFAULT_DISPLAY,
    DEFAULT_VIEWPORT,
    DWELL_DEFAULTS,
    LAYOUTS,
    MOUSE_SIGMA_DEG,
    TLX_KEYS,
    Display,
    dwell_config,
    screen_geometry,
    sigma_axis_deg,
)
from .metrics import EXTRA_FIELDS, TRIAL_METRIC_FIELDS, compute_trial_metrics, split_words, trial_window

# STUDY_PROTOCOL §7: a phrase with more than this fraction of tracking loss is excluded.
MAX_TRACKING_LOSS = 0.30


def _flag(t: pd.DataFrame, column: str) -> pd.Series:
    """A boolean column of `t`, all False when it is absent (frames built before the column existed)."""
    if column not in t:
        return pd.Series(False, index=t.index)
    return t[column].fillna(False).astype(bool)


@dataclass(frozen=True)
class ExclusionRule:
    """One pre-registered trial exclusion (STUDY_PROTOCOL §7)."""

    reason: str  # the `exclusionReason` value
    description: str  # what the rule tests (README, report)
    applies: Callable[[pd.DataFrame], pd.Series]  # trials -> bool per trial
    # May be switched off for a robustness analysis (`report --include <reason>`); the trials it
    # matches are then analysed, and still flagged in `exclusionFlags`.
    waivable: bool = False


# Every trial exclusion, in the order they are checked: a trial's `exclusionReason` is the first
# rule that applies to it (and is not waived), `exclusionFlags` lists every rule that applies.
EXCLUSION_RULES: tuple[ExclusionRule, ...] = (
    ExclusionRule(
        "test mode",
        "the session ran in test or autopilot mode (other than a reduced-protocol pilot, below)",
        lambda t: t["testMode"] & ~_flag(t, "reducedPilot"),
    ),
    ExclusionRule(
        "reduced protocol",
        "a pilot session with real input on the reduced protocol (one test phrase per condition, no practice); "
        "waive it to analyse a pilot",
        lambda t: _flag(t, "reducedPilot"),
        waivable=True,
    ),
    ExclusionRule("practice", "practice and warm-up phrases", lambda t: t["practice"]),
    ExclusionRule("skipped", "the experimenter skipped the phrase (`skip_trial`)", lambda t: t["skipped"]),
    ExclusionRule(
        "recalibrated",
        "the attempt was interrupted by a recalibration (`recalibrate` in the trial); the runner re-runs "
        "the phrase as attempt 2, 3, …, which counts as a normal trial",
        lambda t: t["recalibrated"],
    ),
    ExclusionRule("incomplete", "no `done` event (the phrase was never finished)", lambda t: ~t["completed"]),
    ExclusionRule(
        "paused",
        "a `pause` event inside the trial (experimenter, fullscreen exit, tracking lost, source error, "
        "blocked navigation): paused time inflates S in WPM",
        lambda t: t["paused"],
        waivable=True,
    ),
    ExclusionRule(
        "decoder_fallback",
        "an LLM-condition trial with metrics.fallbacks > 0 (the condition effectively became n-gram); "
        "n-gram trials are unaffected",
        lambda t: (t["decoder"] == "llm") & (pd.to_numeric(t["fallbacks"], errors="coerce").fillna(0) > 0),
        waivable=True,
    ),
    ExclusionRule(
        "tracking loss > 30%",
        f"trackingLostMs / (1000 · durationS) > {MAX_TRACKING_LOSS:.2f}",
        lambda t: t["trackingLostFrac"].fillna(0) > MAX_TRACKING_LOSS,
    ),
    ExclusionRule("no entry", "WPM is 0 (fewer than two selections or one character)", lambda t: ~(t["wpm"] > 0)),
)
EXCLUSION_REASONS: tuple[str, ...] = tuple(r.reason for r in EXCLUSION_RULES)
WAIVABLE_REASONS: tuple[str, ...] = tuple(r.reason for r in EXCLUSION_RULES if r.waivable)

RECALIBRATION_EVENTS = frozenset({"recalibrate", "calibration", "validation"})
# ARCHITECTURE §12: a pause ends with exactly one of these.
PAUSE_END_EVENTS = frozenset({"resume", "recalibrate", "skip_trial", "skip_block", "session_end"})
# Session-level events that cannot occur inside a trial: they close a trial that never logged
# `trial_end` (e.g. the app was reloaded mid-trial).
TRIAL_BOUNDARY_EVENTS = frozenset({"session_start", "block_start", "condition_start", "tlx", "session_end"})


@dataclass
class StudyData:
    trials: pd.DataFrame  # one row per (participant, session, trial index), indexed by trial_id
    logged: pd.DataFrame  # TS-logged TrialMetrics, indexed by trial_id (trials that have them)
    events: dict[str, list[dict]]  # trial_id -> the events the metrics were computed from
    tlx: pd.DataFrame
    validations: pd.DataFrame
    sessions: pd.DataFrame
    files: pd.DataFrame  # every JSON file found and what happened to it
    waived: tuple[str, ...] = ()  # exclusion rules switched off (robustness analysis), in rule order

    @property
    def synthetic(self) -> bool:
        return bool(len(self.sessions)) and bool(self.sessions["synthetic"].fillna(False).any())


# ---------------------------------------------------------------------------
# Files
# ---------------------------------------------------------------------------


@dataclass
class _Upload:
    path: Path
    kind: str  # 'trial' | 'session'
    payload: dict
    saved: datetime
    pid: str  # participantId as written in the payload
    session: int


def _parse_time(value, path: Path) -> datetime:
    if isinstance(value, str):
        try:
            parsed = datetime.fromisoformat(value)
            return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
        except ValueError:
            pass
    return datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc)


def _read_files(logs_dir: Path) -> tuple[list[_Upload], list[dict]]:
    uploads, inventory = [], []
    for path in sorted(Path(logs_dir).rglob("*.json")):
        row = {"path": path.relative_to(logs_dir).as_posix(), "kind": None, "participant": None, "session": None}
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            inventory.append({**row, "status": "unreadable", "detail": str(exc)[:120]})
            continue
        if isinstance(data, dict) and data.get("kind") in ("trial", "session") and isinstance(data.get("payload"), dict):
            kind, payload, saved = data["kind"], data["payload"], _parse_time(data.get("savedAt"), path)
        elif isinstance(data, dict) and {"sessionId", "events", "plan"} <= data.keys():
            kind, payload, saved = "session", data, _parse_time(None, path)  # an exported session log
        else:
            inventory.append({**row, "status": "ignored", "detail": "not a FewKey log upload"})
            continue
        pid = str(payload.get("participantId") or data.get("participantId") or "")
        session = payload.get("session", data.get("session"))
        if not pid or not isinstance(session, int) or (kind == "trial" and not isinstance(payload.get("trial"), dict)):
            inventory.append({**row, "kind": kind, "status": "ignored", "detail": "missing participantId/session/trial"})
            continue
        uploads.append(_Upload(path, kind, payload, saved, pid, session))
        inventory.append({**row, "kind": kind, "participant": pid, "session": session, "status": "used", "detail": ""})
    return uploads, inventory


def _display_names(uploads: list[_Upload]) -> dict[str, str]:
    """Case-folded participant key -> the most common spelling (ties: alphabetical)."""
    spellings: dict[str, Counter] = {}
    for u in uploads:
        spellings.setdefault(u.pid.strip().casefold(), Counter())[u.pid.strip()] += 1
    return {key: min(c.items(), key=lambda kv: (-kv[1], kv[0]))[0] for key, c in spellings.items()}


# ---------------------------------------------------------------------------
# Session event streams
# ---------------------------------------------------------------------------


def _truthy_setting(settings: dict, *keys: str) -> bool:
    return any(settings.get(k) not in (None, False, 0, "", "off", "false") for k in keys)


def _is_reduced_pilot(test_mode: object) -> bool:
    """True for a `settings.testMode` record (setup.ts testModeRecord) of a real-input pilot: the reduced
    protocol only, with no autopilot and no mouse standing in for the camera channels."""
    return (
        isinstance(test_mode, dict)
        and bool(test_mode.get("reducedProtocol"))
        and not test_mode.get("autopilot")
        and not test_mode.get("mouseForAllChannels")
    )


@dataclass
class _SessionParse:
    meta: dict
    # trial index -> its last attempt: {index, attempt, events, trial_start, condition_start, validation, drift}
    trials: dict[int, dict]
    aborted: list[dict]  # earlier attempts of a trial (aborted by a recalibration)
    tlx: list[dict]
    validations: list[dict]


def _validation_fields(report: dict) -> dict:
    err, sd = report.get("meanErrDeg"), report.get("meanSdDeg")
    sigma = float(sigma_axis_deg(err, sd)) if isinstance(err, (int, float)) and isinstance(sd, (int, float)) else math.nan
    return {
        "valMeanErrPx": report.get("meanErrPx"),
        "valMeanSdPx": report.get("meanSdPx"),
        "valMeanErrDeg": err,
        "valMeanSdDeg": sd,
        "sigmaDeg": sigma,
        # Closed loop (cursor shown: mouse, head) vs open loop (gaze); None in logs that predate it.
        "valCursorShown": report.get("cursorShown"),
    }


def _parse_session(upload: _Upload) -> _SessionParse:
    """Walk one session log: per-trial windows with their context, TLX and validations."""
    payload = upload.payload
    events = [e for e in payload.get("events", []) if isinstance(e, dict)]
    start = next((e for e in events if e.get("type") == "session_start"), {})
    settings = payload.get("settings") or start.get("settings") or {}
    viewport = start.get("viewport") or {}
    display = payload.get("display") or start.get("display") or {}
    meta = {
        "sessionId": payload.get("sessionId", start.get("sessionId")),
        "participantNumber": payload.get("participantNumber", start.get("participantNumber")),
        "appVersion": payload.get("appVersion", start.get("appVersion")),
        "wall": start.get("wall"),
        "viewportW": viewport.get("w"),
        "viewportH": viewport.get("h"),
        "pxPerCm": display.get("pxPerCm"),
        "viewingDistanceCm": display.get("viewingDistanceCm"),
        "testMode": _truthy_setting(settings, "testMode", "autopilot"),
        "reducedPilot": _is_reduced_pilot(settings.get("testMode")) and not _truthy_setting(settings, "autopilot"),
        "synthetic": bool(settings.get("synthetic", False)),
        "plannedTrials": sum(len(c.get("trials", [])) for b in (payload.get("plan") or {}).get("blocks", []) for c in b.get("conditions", [])),
        "startedTrials": len({(e.get("trial") or {}).get("index") for e in events if e.get("type") == "trial_start"}),
        "completed": any(e.get("type") == "session_end" for e in events),
    }
    trials: dict[int, dict] = {}
    aborted: list[dict] = []
    tlx, validations = [], []
    block = condition = drift = None
    current_validation: dict[str, dict] = {}
    validation_attempts: Counter = Counter()
    trial_attempts: Counter = Counter()  # trial_start events per trial index (fallback attempt number)
    open_trial: dict | None = None

    def close(trial: dict | None) -> None:
        if trial is None:
            return
        if trial["index"] in trials:  # a repeated trial: the earlier attempt was aborted
            aborted.append(trials[trial["index"]])
        trials[trial["index"]] = trial

    for e in events:
        kind = e.get("type")
        if open_trial is not None and kind in TRIAL_BOUNDARY_EVENTS:
            close(open_trial)
            open_trial = None
        if open_trial is not None and kind != "trial_start":
            open_trial["events"].append(e)
        if kind == "recalibrate" and open_trial is not None:
            # The runner aborts the trial (no trial_end) and repeats it after the channel setup.
            close(open_trial)
            open_trial = None
        elif kind == "block_start":
            block = e.get("blockIndex")
        elif kind == "condition_start":
            condition = e
        elif kind == "drift":
            drift = e
        elif kind == "validation" and isinstance(e.get("report"), dict):
            channel = e.get("channel") or e["report"].get("channel")
            validation_attempts[(block, channel)] += 1
            fields = _validation_fields(e["report"])
            current_validation[channel] = fields
            validations.append(
                {
                    "blockIndex": block,
                    "channel": channel,
                    "attempt": validation_attempts[(block, channel)],
                    "accepted": e.get("accepted"),
                    "override": bool(e.get("override", False)),
                    "medianErrPx": e["report"].get("medianErrPx"),
                    "inTrial": open_trial is not None,
                    "t": e.get("t"),
                    **fields,
                }
            )
        elif kind == "trial_start" and isinstance(e.get("trial"), dict):
            close(open_trial)
            channel = (e.get("condition") or {}).get("channel")
            trial_attempts[e["trial"].get("index")] += 1
            open_trial = {
                "index": e["trial"].get("index"),
                "attempt": _attempt([e], trial_attempts[e["trial"].get("index")]),
                "events": [e],
                "trial_start": e,
                "condition_start": condition,
                "validation": current_validation.get(channel),
                "drift": drift,
            }
            drift = None
        elif kind == "trial_end" and open_trial is not None:
            close(open_trial)
            open_trial = None
        elif kind == "tlx" and isinstance(e.get("ratings"), dict):
            cond = e.get("condition") or {}
            ratings = {k: e["ratings"].get(k) for k in TLX_KEYS}
            values = [v for v in ratings.values() if isinstance(v, (int, float))]
            tlx.append(
                {
                    "blockIndex": e.get("blockIndex"),
                    "conditionIndex": e.get("conditionIndex"),
                    "channel": cond.get("channel"),
                    "keys": cond.get("keys"),
                    "decoder": cond.get("decoder"),
                    "layoutId": cond.get("layoutId"),
                    **ratings,
                    "rtlx": e.get("rtlx"),
                    "rtlxRecomputed": sum(values) / len(TLX_KEYS) if len(values) == len(TLX_KEYS) else math.nan,
                    "t": e.get("t"),
                }
            )
    close(open_trial)
    meta["abortedAttempts"] = len(aborted)
    return _SessionParse(meta, trials, aborted, tlx, validations)


# ---------------------------------------------------------------------------
# Trial rows
# ---------------------------------------------------------------------------


def trial_id(participant_key: str, session: int, index: int) -> str:
    return f"{participant_key}|S{session}|t{index:03d}"


def _geometry_fields(cond_start: dict | None, keys: int, viewport: tuple[int, int], display: Display) -> dict:
    """Geometry summary from `condition_start`, else recomputed for the session's viewport."""
    logged = (cond_start or {}).get("geometry") or {}
    computed = screen_geometry(viewport[0], viewport[1], keys).summary(display)
    out = {k: logged.get(k, computed[k]) for k in computed}
    if out["minLetterSideDeg"] is None:
        out["minLetterSideDeg"] = computed["minLetterSideDeg"]
    out["geometrySource"] = "condition_start" if logged else "computed"
    return out


def _dwell_fields(cond_start: dict | None, display: Display) -> dict:
    logged = (cond_start or {}).get("dwell") or {}
    defaults = dwell_config(display)
    return {k: logged.get(k, defaults[k]) for k in (*DWELL_DEFAULTS, "hysteresisPx")}


def _flags(events: list[dict]) -> dict:
    kinds = {e.get("type") for e in events}
    return {
        "skipped": "skip_trial" in kinds,
        "recalibrated": bool(kinds & RECALIBRATION_EVENTS),
        "completed": "done" in kinds,
    }


def _attempt(events: Sequence[dict], fallback: int = 1) -> int:
    """`trial_start.attempt` (1 = first run, 2+ = re-run after a recalibration), or `fallback` (the
    position among the session log's starts of this trial) when it is missing or malformed."""
    start = next((e for e in events if e.get("type") == "trial_start"), {})
    value = start.get("attempt")
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 1 else fallback


def _time(e: dict) -> float | None:
    t = e.get("t")
    return float(t) if isinstance(t, (int, float)) and not isinstance(t, bool) and math.isfinite(t) else None


def pause_summary(events: Sequence[dict]) -> dict:
    """The pauses inside a trial's window (`metrics.trial_window`: strictly between `trial_start`
    and `trial_end`, the window the metrics use).

    * `paused`: the window contains a `pause` event (exclusion rule "paused");
    * `pauses`: the number of `pause` events;
    * `pausedMs`: the summed pause → end intervals, where a pause ends at the next `resume`,
      `recalibrate`, `skip_trial`, `skip_block` or `session_end` (ARCHITECTURE §12); 0 without
      pauses, NaN when not computable (a pause without its end inside the window, e.g. a session
      that ended or crashed while paused, or an event without a numeric `t`);
    * `pauseReasons`: the distinct `pause.reason` values in order, joined by "; ".
    """
    count, total, computable = 0, 0.0, True
    open_pause, opened_at = False, None
    reasons: list[str] = []
    for e in trial_window(events):
        kind = e.get("type")
        if kind == "pause":
            count += 1
            reason = e.get("reason") if isinstance(e.get("reason"), str) and e.get("reason") else "unknown"
            if reason not in reasons:
                reasons.append(reason)
            if not open_pause:  # a second pause before the first ended (malformed): one interval
                open_pause, opened_at = True, _time(e)
        elif kind in PAUSE_END_EVENTS and open_pause:
            ended_at = _time(e)
            if opened_at is None or ended_at is None:
                computable = False
            else:
                total += ended_at - opened_at
            open_pause, opened_at = False, None
    if open_pause:
        computable = False
    return {
        "paused": count > 0,
        "pauses": count,
        "pausedMs": total if computable else math.nan,
        "pauseReasons": "; ".join(reasons),
    }


def _trial_row(
    key: str,
    name: str,
    session: int,
    payload_like: dict,
    events: list[dict],
    context: dict | None,
    meta: dict | None,
    source: str,
) -> dict:
    trial, cond = payload_like["trial"], payload_like.get("condition") or {}
    meta = meta or {}
    keys = int(cond.get("keys") or len(LAYOUTS.get(cond.get("layoutId"), ())) or 0)
    viewport = (meta.get("viewportW") or DEFAULT_VIEWPORT[0], meta.get("viewportH") or DEFAULT_VIEWPORT[1])
    display = (
        Display(meta["pxPerCm"], meta["viewingDistanceCm"])
        if meta.get("pxPerCm") and meta.get("viewingDistanceCm")
        else DEFAULT_DISPLAY
    )
    cond_start = (context or {}).get("condition_start")
    layout = (cond_start or {}).get("layout") or {}
    groups = tuple(layout.get("groups") or LAYOUTS.get(cond.get("layoutId"), ()))
    validation = (context or {}).get("validation")
    drift = (context or {}).get("drift") or {}
    return {
        "trial_id": trial_id(key, session, int(trial["index"])),
        "participant": name,
        "participantKey": key,
        "participantNumber": meta.get("participantNumber"),
        "session": session,
        "sessionId": payload_like.get("sessionId") or meta.get("sessionId"),
        "blockIndex": payload_like.get("blockIndex"),
        "conditionIndex": payload_like.get("conditionIndex"),
        "trialIndex": int(trial["index"]),
        "attempt": _attempt(events, (context or {}).get("attempt", 1)),
        "practice": bool(trial.get("practice")),
        "phrase": str(trial.get("phrase", "")),
        "channel": cond.get("channel"),
        "keys": keys,
        "decoder": cond.get("decoder"),
        "layoutId": cond.get("layoutId"),
        "groups": groups,
        "decoderLabel": payload_like.get("decoderLabel"),
        "source": source,
        "testMode": bool(meta.get("testMode")) or bool(payload_like.get("testMode")),
        "reducedPilot": bool(meta.get("reducedPilot")) or _is_reduced_pilot(payload_like.get("testMode")),
        "viewportW": viewport[0],
        "viewportH": viewport[1],
        "pxPerCm": display.px_per_cm,
        "viewingDistanceCm": display.viewing_distance_cm,
        **_geometry_fields(cond_start, keys, viewport, display),
        **_dwell_fields(cond_start, display),
        **(validation or {}),
        "validationSource": "session" if validation else None,
        "driftDeg": drift.get("distDeg"),
        "driftApplied": drift.get("applied"),
        **_flags(events),
        **pause_summary(events),
    }


def _fill_validation(trials: pd.DataFrame) -> pd.DataFrame:
    """σ for trials without a preceding validation: the participant × channel mean (head/gaze), or
    the nominal mouse value (the mouse is never validated)."""
    cols = ["valMeanErrPx", "valMeanSdPx", "valMeanErrDeg", "valMeanSdDeg", "sigmaDeg"]
    for c in cols:
        if c not in trials:
            trials[c] = np.nan
        trials[c] = pd.to_numeric(trials[c], errors="coerce")
    known = trials[trials["validationSource"].notna()]
    means = known.groupby(["participantKey", "channel"])[cols].mean()
    for idx in trials.index[trials["validationSource"].isna()]:
        k = (trials.at[idx, "participantKey"], trials.at[idx, "channel"])
        if trials.at[idx, "channel"] == "mouse":
            trials.at[idx, "sigmaDeg"] = MOUSE_SIGMA_DEG
            trials.at[idx, "validationSource"] = "nominal (mouse)"
        elif k in means.index:
            trials.loc[idx, cols] = means.loc[k].values
            trials.at[idx, "validationSource"] = "participant mean"
    return trials


def _derived(trials: pd.DataFrame) -> pd.DataFrame:
    # A session known only from trial uploads takes the participant number of the others.
    trials["participantNumber"] = trials.groupby("participantKey")["participantNumber"].transform(
        lambda s: s.dropna().iloc[0] if s.notna().any() else np.nan
    )
    words = trials["phrase"].map(lambda p: len(split_words(p)))
    presented_len = trials["presented"].str.len()
    max_len = np.maximum(presented_len, trials["chars"])
    trials["phraseWords"] = words
    trials["phraseChars"] = presented_len
    trials["logWpm"] = np.log(trials["wpm"].where(trials["wpm"] > 0))
    trials["nextsPerWord"] = trials["nexts"] / words.where(words > 0)
    trials["abortedPerChar"] = trials["abortedDwells"] / trials["chars"].where(trials["chars"] > 0)
    trials["reentriesPerSelection"] = trials["reentries"] / trials["selections"].where(trials["selections"] > 0)
    trials["trackingLostFrac"] = trials["trackingLostMs"] / (1000 * trials["durationS"]).where(trials["durationS"] > 0)
    # Counts behind the error rates, for the logit models (stats.py).
    trials["msdCount"] = (trials["msdErrorRate"] / 100 * max_len).round().astype("Int64")
    trials["msdN"] = max_len
    trials["werCount"] = np.minimum((trials["wer"] / 100 * words).round(), words).astype("Int64")
    return trials


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


# The server's file stamp: `<YYYYmmdd-HHMMSS-ffffff>[.n]_`, where `.n` marks the n-th later file
# saved within the same microsecond (server/fewkey_server/logs.py).
_STAMP = re.compile(r"^\d{8}-\d{6}-\d{6}(?:\.(\d+))?_")


def _save_order(u: _Upload, rel) -> tuple:
    """Sort key of an upload in save order: `savedAt`, then the collision suffix (so `.10` comes
    after `.9` and every `.n` after the plain stamp), then the path."""
    match = _STAMP.match(u.path.name)
    return u.saved, int(match.group(1) or 0) if match else 0, rel(u)


def _deduplicate(uploads: list[_Upload], rel) -> tuple[dict, dict, set[str]]:
    """Latest upload per trial (participant, session, index) and per session log (sessionId);
    returns (trials, sessions, paths of the superseded duplicates)."""
    latest: dict[str, dict[tuple, _Upload]] = {"trial": {}, "session": {}}
    duplicates: set[str] = set()
    for u in uploads:
        key = u.pid.strip().casefold()
        detail = u.payload["trial"].get("index") if u.kind == "trial" else (u.payload.get("sessionId") or rel(u))
        slot, table = (key, u.session, detail), latest[u.kind]
        best = table.get(slot)
        if best is not None and _save_order(u, rel) <= _save_order(best, rel):
            duplicates.add(rel(u))
            continue
        if best is not None:
            duplicates.add(rel(best))
        table[slot] = u
    return latest["trial"], latest["session"], duplicates


def load_logs(logs_dir: Path, include: Iterable[str] = ()) -> StudyData:
    """Read every log under `logs_dir` into analysis tables (see the module docstring).

    `include` names waivable exclusion rules (WAIVABLE_REASONS: "paused", "decoder_fallback") to
    switch off for a robustness analysis; see `mark_exclusions`.
    """
    waived = waived_rules(include)
    logs_dir = Path(logs_dir)

    def rel(u: _Upload) -> str:
        return u.path.relative_to(logs_dir).as_posix()

    uploads, inventory = _read_files(logs_dir)
    names = _display_names(uploads)
    trial_uploads, session_uploads, duplicates = _deduplicate(uploads, rel)

    # Session logs, oldest first, so a later log of the same participant/session wins per trial.
    parsed: dict[tuple[str, int], list[tuple[_Upload, _SessionParse]]] = {}
    session_rows, tlx_rows, validation_rows = [], [], []
    for (key, session, _), u in sorted(session_uploads.items(), key=lambda kv: kv[1].saved):
        sp = _parse_session(u)
        parsed.setdefault((key, session), []).append((u, sp))
        base = {"participant": names[key], "participantKey": key, "session": session, "sessionId": sp.meta["sessionId"]}
        session_rows.append({**base, **sp.meta, "savedAt": u.saved.isoformat(), "source": "session log", "file": rel(u)})
        tlx_rows += [{**base, **r} for r in sp.tlx]
        validation_rows += [{**base, **r} for r in sp.validations]

    def session_context(key: str, session: int, index: int, session_id: str | None):
        """(trial context, session meta) from the matching session log, preferring the same sessionId."""
        candidates = parsed.get((key, session), [])
        ordered = sorted(candidates, key=lambda c: (c[1].meta["sessionId"] == session_id, c[0].saved), reverse=True)
        for _, sp in ordered:
            if index in sp.trials:
                return sp.trials[index], sp.meta
        return None, (ordered[0][1].meta if ordered else None)

    # Trials: every upload, then the session-log trials that were never uploaded.
    rows: dict[str, dict] = {}
    logged_rows: dict[str, dict] = {}
    events_by_trial: dict[str, list[dict]] = {}
    for (key, session, index), u in trial_uploads.items():
        context, meta = session_context(key, session, index, u.payload.get("sessionId"))
        events = [e for e in u.payload.get("events", []) if isinstance(e, dict)]
        row = _trial_row(key, names[key], session, u.payload, events, context, meta, "trial upload")
        rows[row["trial_id"]], events_by_trial[row["trial_id"]] = row, events
        if isinstance(u.payload.get("metrics"), dict):
            logged_rows[row["trial_id"]] = u.payload["metrics"]
    for (key, session), items in parsed.items():
        for _, sp in items:
            missing = [(c, "session log") for i, c in sp.trials.items() if (key, session, i) not in trial_uploads]
            for context, source in missing + [(c, "aborted attempt") for c in sp.aborted]:
                like = {**context["trial_start"], "sessionId": sp.meta["sessionId"],
                        "decoderLabel": (context["condition_start"] or {}).get("decoderLabel")}  # fmt: skip
                row = _trial_row(key, names[key], session, like, context["events"], context, sp.meta, source)
                if source == "aborted attempt":
                    row["trial_id"] += f"|a{row['attempt']}"
                rows[row["trial_id"]], events_by_trial[row["trial_id"]] = row, context["events"]
                end = next((e for e in context["events"] if e.get("type") == "trial_end"), {})
                if isinstance(end.get("metrics"), dict):
                    logged_rows[row["trial_id"]] = end["metrics"]
                else:
                    logged_rows.pop(row["trial_id"], None)

    # Sessions known only from trial uploads (no session log arrived).
    known_sessions = {(r["participantKey"], r["session"]) for r in session_rows}
    for row in rows.values():
        if (row["participantKey"], row["session"]) not in known_sessions:
            known_sessions.add((row["participantKey"], row["session"]))
            session_rows.append(
                {key: row[key] for key in ("participant", "participantKey", "session", "sessionId")}
                | {"completed": False, "source": "trial uploads only"}
            )

    trials = pd.DataFrame(list(rows.values()))
    if len(trials):
        recomputed = pd.DataFrame(
            [{"trial_id": tid, **compute_trial_metrics(r["phrase"], events_by_trial[tid], r["groups"])} for tid, r in rows.items()]
        )
        trials = trials.merge(recomputed, on="trial_id").set_index("trial_id").sort_index()
        trials = mark_exclusions(_derived(_fill_validation(trials)), include=waived)
    logged = pd.DataFrame(
        [{"trial_id": tid, **m} for tid, m in logged_rows.items()], columns=["trial_id", *TRIAL_METRIC_FIELDS]
    ).set_index("trial_id")
    for c in logged.columns.difference(["presented", "transcribed"]):
        logged[c] = pd.to_numeric(logged[c], errors="coerce")

    files = pd.DataFrame(inventory, columns=["path", "kind", "participant", "session", "status", "detail"])
    files.loc[files["path"].isin(duplicates), "status"] = "duplicate"
    sessions = pd.DataFrame(session_rows)
    if len(sessions):
        if "synthetic" not in sessions:
            sessions["synthetic"] = False
        counts = ["participantNumber", "plannedTrials", "startedTrials", "abortedAttempts"]
        sessions[counts] = sessions.reindex(columns=counts).astype("Int64")  # NaN for trial-upload-only sessions
        sessions = sessions.sort_values(["participantKey", "session"]).reset_index(drop=True)
    return StudyData(
        trials=trials,
        logged=logged,
        events=events_by_trial,
        tlx=_dedupe_tlx(pd.DataFrame(tlx_rows)),
        validations=pd.DataFrame(validation_rows),
        sessions=sessions,
        files=files,
        waived=waived,
    )


def _dedupe_tlx(tlx: pd.DataFrame) -> pd.DataFrame:
    """One TLX row per cell administration (the last one logged, e.g. after a restart)."""
    if tlx.empty:
        return tlx
    return tlx.drop_duplicates(["participantKey", "session", "blockIndex", "conditionIndex"], keep="last").reset_index(drop=True)


# ---------------------------------------------------------------------------
# Exclusions (STUDY_PROTOCOL §7), always explicit
# ---------------------------------------------------------------------------


def waived_rules(include: Iterable[str] = ()) -> tuple[str, ...]:
    """The exclusion rules to switch off, validated and in rule order. Only WAIVABLE_REASONS can be
    waived; anything else raises ValueError (so a typo never silently changes the analysis set)."""
    names = {include} if isinstance(include, str) else set(include or ())
    bad = names - set(WAIVABLE_REASONS)
    if bad:
        raise ValueError(
            f"cannot include trials excluded as {', '.join(map(repr, sorted(bad)))}: "
            f"only {', '.join(map(repr, WAIVABLE_REASONS))} can be waived"
        )
    return tuple(r for r in WAIVABLE_REASONS if r in names)


def exclusion_matches(trials: pd.DataFrame) -> pd.DataFrame:
    """Boolean trials × EXCLUSION_REASONS table: which rules apply to which trial (all of them,
    whatever their order or waivers)."""

    def applies(rule: ExclusionRule) -> pd.Series:
        return pd.Series(rule.applies(trials), index=trials.index).fillna(False).astype(bool)

    return pd.DataFrame({r.reason: applies(r) for r in EXCLUSION_RULES}, index=trials.index)


def mark_exclusions(trials: pd.DataFrame, include: Iterable[str] = ()) -> pd.DataFrame:
    """Apply EXCLUSION_RULES. Adds `exclusionReason` (the first rule that applies and is not waived,
    or None), `included` (no such rule) and `exclusionFlags` (every rule that applies, waived or
    not, joined by "; "). `include` waives rules (see `waived_rules`) for a robustness analysis."""
    waived = set(waived_rules(include))
    matches = exclusion_matches(trials)
    reason = pd.Series(None, index=trials.index, dtype=object)
    for name in EXCLUSION_REASONS:
        if name not in waived:
            reason = reason.where(reason.notna() | ~matches[name], name)
    trials = trials.copy()
    trials["exclusionReason"] = reason
    trials["included"] = reason.isna()
    names = np.array(matches.columns, dtype=object)
    trials["exclusionFlags"] = ["; ".join(names[row]) for row in matches.to_numpy(dtype=bool)]
    return trials


def participant_completeness(trials: pd.DataFrame, sessions: int = 2, cells_per_session: int = 18) -> pd.DataFrame:
    """Test cells (channel × keys × decoder × session) with at least one included trial, per
    participant. STUDY_PROTOCOL §7: fewer than half of the planned cells -> reported separately."""
    if trials.empty:
        return pd.DataFrame(columns=["participant", "cellsCompleted", "cellsPlanned", "excluded"])
    planned_sessions = trials.groupby("participant")["session"].max().clip(lower=sessions)
    cells = trials.loc[trials["included"], ["participant", "channel", "keys", "decoder", "session"]].drop_duplicates()
    done = cells.groupby("participant").size().reindex(planned_sessions.index, fill_value=0)
    planned = planned_sessions * cells_per_session
    out = pd.DataFrame({"cellsCompleted": done, "cellsPlanned": planned})
    out["excluded"] = out["cellsCompleted"] < out["cellsPlanned"] / 2
    return out.reset_index()


def analysis_trials(data: StudyData) -> pd.DataFrame:
    """Included trials of participants who completed at least half of their cells."""
    complete = participant_completeness(data.trials)
    keep = set(complete.loc[~complete["excluded"], "participant"])
    t = data.trials
    return t[t["included"] & t["participant"].isin(keep)].copy()


def analysis_tlx(data: StudyData) -> pd.DataFrame:
    """TLX ratings of the analysed participants, without test-mode sessions."""
    if data.tlx.empty:
        return data.tlx
    keep = set(analysis_trials(data)["participant"])
    sessions = data.sessions
    if "testMode" in sessions:
        is_test = sessions["testMode"].fillna(False).astype(bool)
        if "reduced protocol" in data.waived and "reducedPilot" in sessions:
            is_test &= ~sessions["reducedPilot"].fillna(False).astype(bool)
        test = set(sessions.loc[is_test, "sessionId"])
    else:
        test = set()
    return data.tlx[data.tlx["participant"].isin(keep) & ~data.tlx["sessionId"].isin(test)].copy()


# Columns written to trials.csv (the export used by R/art.R), in a readable order.
EXPORT_COLUMNS = (
    "participant", "participantNumber", "session", "sessionId", "blockIndex", "conditionIndex",
    "trialIndex", "attempt", "practice", "phrase", "channel", "keys", "decoder", "layoutId", "decoderLabel",
    "source", "testMode", "reducedPilot", "included", "exclusionReason", "exclusionFlags", "skipped", "recalibrated",
    "completed", "paused", "pauses", "pausedMs", "pauseReasons",
    *TRIAL_METRIC_FIELDS, *EXTRA_FIELDS, "logWpm", "nextsPerWord", "abortedPerChar",
    "reentriesPerSelection", "trackingLostFrac", "phraseWords", "phraseChars", "msdCount", "msdN",
    "werCount", "letterW", "letterH", "controlW", "controlH", "minLetterSidePx", "minLetterSideDeg",
    "geometrySource", "lockOnMs", "dwellMs", "resumeTtlMs", "refractoryMs", "hysteresisPx",
    "valMeanErrDeg", "valMeanSdDeg", "valMeanErrPx", "valMeanSdPx", "sigmaDeg", "validationSource",
    "driftDeg", "driftApplied", "viewportW", "viewportH", "pxPerCm", "viewingDistanceCm",
)  # fmt: skip
