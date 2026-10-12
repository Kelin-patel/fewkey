"""Synthetic logs -> load_logs round trip, de-duplication and tolerance of partial data."""

import json
import math
import re
import shutil
from dataclasses import replace

import pandas as pd
import pytest

from fewkey_analysis.design import flatten_trials, generate_session_plan
from fewkey_analysis.load import (
    EXCLUSION_REASONS,
    analysis_trials,
    load_logs,
    mark_exclusions,
    participant_completeness,
)
from fewkey_analysis.metrics import TRIAL_METRIC_FIELDS, cross_check
from fewkey_analysis.paths import PHRASES_JSON
from fewkey_analysis.synth import CHANNEL_MODELS, generate_study, prepare_output

ELIGIBLE = json.loads(PHRASES_JSON.read_text(encoding="utf-8"))["eligible"]
# server/fewkey_server/logs.py _FILE_NAME
FILE_NAME = re.compile(r"^\d{8}-\d{6}-\d{6}(?:\.\d+)?_(trial|session)(?:_[A-Za-z0-9_-]+)?\.json$")


def _files(root, pattern="*_trial_*.json"):
    return sorted(root.rglob(pattern))


def test_files_follow_the_server_layout(synth_dir):
    files = _files(synth_dir, "*.json")
    assert files
    for f in files:
        rel = f.relative_to(synth_dir).parts
        assert rel[0].startswith("P") and rel[1] in ("S1", "S2")
        record = json.loads(f.read_text(encoding="ascii"))
        assert set(record) == {"participantId", "session", "kind", "name", "savedAt", "payload"}
        match = FILE_NAME.match(f.name)
        assert match and match.group(1) == record["kind"], f.name


def test_round_trip_reproduces_every_planned_trial(synth_data):
    trials = synth_data.trials
    for (pid, session), got in trials.groupby(["participant", "session"]):
        number = int(pid[1:])
        plan = {t["trial"]["index"]: t for t in flatten_trials(generate_session_plan(pid, number, session, ELIGIBLE))}
        for row in got.itertuples():
            planned = plan[row.trialIndex]
            assert row.phrase == planned["trial"]["phrase"]
            assert row.practice == planned["trial"]["practice"]
            assert (row.channel, row.keys, row.decoder) == tuple(planned["condition"][k] for k in ("channel", "keys", "decoder"))
            assert row.decoderLabel == planned["decoderLabel"]
    # 3 participants × 2 sessions × 57 trials, minus the third participant's crashed last block.
    assert (trials["source"] != "aborted attempt").sum() == 5 * 57 + 2 * 19


def test_recomputed_metrics_equal_the_logged_ones(synth_data):
    summary, detail = cross_check(synth_data.logged, synth_data.trials)
    assert len(synth_data.logged) == (synth_data.trials["source"] != "aborted attempt").sum()
    assert summary["mismatches"].sum() == 0, detail.head()
    assert set(summary["field"]) == set(TRIAL_METRIC_FIELDS)


def test_partial_session_keeps_its_trials_and_borrows_validation(synth_data):
    sessions = synth_data.sessions.set_index(["participant", "session"])
    assert sessions.loc[("P03", 2), "source"] == "trial uploads only"
    assert not sessions.loc[("P03", 2), "completed"]
    partial = synth_data.trials.query("participant == 'P03' and session == 2 and channel != 'mouse'")
    assert len(partial) and (partial["validationSource"] == "participant mean").all()
    assert partial["sigmaDeg"].notna().all()
    assert (partial["geometrySource"] == "computed").all()


def test_tables_have_tlx_and_validations(synth_data):
    tlx = synth_data.tlx
    # 18 cells per complete session; the crashed session's TLX ratings were never uploaded.
    assert len(tlx) == 5 * 18
    assert tlx["rtlx"].sub(tlx["rtlxRecomputed"]).abs().max() < 1e-9
    v = synth_data.validations
    assert set(v["channel"]) == {"head", "gaze"} and v["sigmaDeg"].gt(0).all()


def test_exclusions_are_explicit(synth_data):
    t = synth_data.trials
    assert set(t["exclusionReason"].dropna()) <= set(EXCLUSION_REASONS)
    assert (t.loc[t["practice"], "exclusionReason"] == "practice").all()
    assert t["included"].sum() == len(analysis_trials(synth_data))
    assert not participant_completeness(t)["excluded"].any()


EXCLUSION_BASE = {"testMode": False, "practice": False, "skipped": False, "recalibrated": False, "completed": True,
                  "paused": False, "decoder": "llm", "fallbacks": 0, "trackingLostFrac": 0.1, "wpm": 5.0}  # fmt: skip


def test_mark_exclusions_order_and_tracking_threshold():
    base = EXCLUSION_BASE
    rows = pd.DataFrame(
        [
            base,
            {**base, "trackingLostFrac": 0.31},
            {**base, "trackingLostFrac": 0.30},
            {**base, "practice": True, "skipped": True},
            {**base, "completed": False, "wpm": 0.0},
            {**base, "wpm": 0.0},
            {**base, "testMode": True, "practice": True},
            {**base, "paused": True, "trackingLostFrac": 0.5},
            {**base, "fallbacks": 2, "trackingLostFrac": 0.5},
            {**base, "paused": True, "fallbacks": 1},
            {**base, "decoder": "ngram", "fallbacks": 3},
            {**base, "completed": False, "paused": True},
        ]
    )
    marked = mark_exclusions(rows)
    reasons = [None if pd.isna(r) else r for r in marked["exclusionReason"]]
    assert reasons == [None, "tracking loss > 30%", None, "practice", "incomplete", "no entry", "test mode",
                       "paused", "decoder_fallback", "paused", None, "incomplete"]  # fmt: skip
    assert list(marked["included"]) == [r is None for r in reasons]
    assert marked.at[9, "exclusionFlags"] == "paused; decoder_fallback"
    assert marked.at[0, "exclusionFlags"] == "" and marked.at[10, "exclusionFlags"] == ""


@pytest.fixture()
def copy_of(synth_dir, tmp_path):
    root = tmp_path / "logs"
    shutil.copytree(synth_dir, root)
    return root


def test_duplicate_upload_keeps_the_latest(copy_of, synth_data):
    original = _files(copy_of)[5]
    record = json.loads(original.read_text())
    record["savedAt"] = "2030-01-01T00:00:00+00:00"
    record["payload"]["metrics"]["wpm"] = 999.0
    (original.parent / ("29991231-000000-000000_trial_retry.json")).write_text(json.dumps(record))
    data = load_logs(copy_of)
    tid = f"{record['payload']['participantId'].casefold()}|S{record['session']}|t{record['payload']['trial']['index']:03d}"
    assert data.logged.at[tid, "wpm"] == 999.0
    duplicates_before = (synth_data.files["status"] == "duplicate").sum()
    assert (data.files["status"] == "duplicate").sum() == duplicates_before + 1
    assert len(data.trials) == len(synth_data.trials)


def test_same_microsecond_uploads_keep_the_highest_collision_suffix(copy_of):
    """The server names a second save in the same microsecond `<stamp>.1_…`, a third `<stamp>.2_…`,
    and so on; with equal `savedAt` the highest suffix is the latest (`.10` after `.9`)."""
    original = _files(copy_of)[5]
    record = json.loads(original.read_text())
    stamp = "29991231-000000-000000"
    record["savedAt"] = "2999-12-31T00:00:00+00:00"
    for suffix, wpm in (("", 1.0), (".9", 9.0), (".10", 10.0), (".2", 2.0)):
        record["payload"]["metrics"]["wpm"] = wpm
        (original.parent / f"{stamp}{suffix}_trial_retry.json").write_text(json.dumps(record))
    data = load_logs(copy_of)
    tid = f"{record['payload']['participantId'].casefold()}|S{record['session']}|t{record['payload']['trial']['index']:03d}"
    assert data.logged.at[tid, "wpm"] == 10.0
    status = data.files.set_index("path")["status"]
    rel = original.parent.relative_to(copy_of).as_posix()
    assert status[f"{rel}/{stamp}.10_trial_retry.json"] == "used"
    assert (status[[f"{rel}/{stamp}{s}_trial_retry.json" for s in ("", ".9", ".2")]] == "duplicate").all()


def test_participants_are_grouped_case_insensitively(copy_of):
    for f in _files(copy_of / "P02"):
        record = json.loads(f.read_text())
        if record["payload"]["trial"]["index"] % 2:
            record["payload"]["participantId"] = "p02"
            f.write_text(json.dumps(record))
    data = load_logs(copy_of)
    assert sorted(data.trials["participant"].unique()) == ["P01", "P02", "P03"]


def test_trials_without_upload_are_rebuilt_from_the_session_log(copy_of, synth_data):
    for f in _files(copy_of / "P01" / "S1"):
        if "_t010_" in f.name:
            f.unlink()
    data = load_logs(copy_of)
    tid = "p01|S1|t010"
    assert data.trials.at[tid, "source"] == "session log"
    for field in TRIAL_METRIC_FIELDS:
        a, b = data.trials.at[tid, field], synth_data.trials.at[tid, field]
        assert a == b or (isinstance(a, float) and math.isnan(a) and math.isnan(b))


def test_bad_files_are_listed_not_fatal(copy_of):
    (copy_of / "P01" / "S1" / "broken.json").write_text("{not json")
    (copy_of / "notes.json").write_text(json.dumps({"hello": 1}))
    data = load_logs(copy_of)
    status = data.files.set_index("path")["status"]
    assert status["P01/S1/broken.json"] == "unreadable"
    assert status["notes.json"] == "ignored"


def test_exported_session_and_test_mode(copy_of):
    session_file = _files(copy_of / "P02" / "S1", "*_session_*.json")[0]
    payload = json.loads(session_file.read_text())["payload"]
    payload["settings"]["testMode"] = True
    session_file.unlink()
    (copy_of / "export.json").write_text(json.dumps(payload))  # the app's "Export JSON" format
    data = load_logs(copy_of)
    rows = data.trials.query("participant == 'P02' and session == 1")
    assert (rows["exclusionReason"] == "test mode").all()
    assert data.sessions.set_index(["participant", "session"]).loc[("P02", 1), "testMode"]


def test_generation_is_deterministic_and_refuses_foreign_dirs(tmp_path, make_config):
    cfg = make_config(participants=1, sessions=1, pointer_hz=2.0)
    a, b = tmp_path / "a", tmp_path / "b"
    generate_study(a, cfg)
    generate_study(b, cfg)
    fa, fb = sorted(p.relative_to(a) for p in a.rglob("*.json")), sorted(p.relative_to(b) for p in b.rglob("*.json"))
    assert fa == fb
    assert all((a / p).read_bytes() == (b / p).read_bytes() for p in fa)
    with pytest.raises(FileExistsError):
        generate_study(a, cfg)
    generate_study(a, replace(cfg, seed=99), overwrite=True)
    foreign = tmp_path / "foreign"
    foreign.mkdir()
    (foreign / "keep.txt").write_text("x")
    with pytest.raises(FileExistsError):
        prepare_output(foreign, overwrite=True)


def test_recalibration_aborts_the_attempt_and_repeats_the_trial(tmp_path, make_config):
    """As the runner does: a mid-trial recalibration leaves an attempt without trial_end, then the
    same trial runs again as attempt 2 (web/src/study/runner/session.ts). Exclusion rule (a): the
    interrupted attempt is excluded as "recalibrated", the re-run counts as a normal trial."""
    calm = {ch: replace(m, long_loss_p=0.0) for ch, m in CHANNEL_MODELS.items()}  # no tracking_lost pauses
    cfg = make_config(participants=1, sessions=1, pointer_hz=2.0, skip_p=0.0, recalibrate_p=1.0, pause_p=0.0,
                      fallback_trial_p=0.0, channel_models=calm, truncate_last_session=False)  # fmt: skip
    generate_study(tmp_path / "logs", cfg)
    data = load_logs(tmp_path / "logs")
    t = data.trials
    aborted = t[t["source"] == "aborted attempt"]
    camera = t[(t["channel"] != "mouse") & (t["source"] == "trial upload")]
    assert len(aborted) == len(camera) == 38
    assert (aborted["attempt"] == 1).all() and (camera["attempt"] == 2).all()
    assert aborted.index.str.endswith("|a1").all()
    assert (aborted.loc[~aborted["practice"], "exclusionReason"] == "recalibrated").all()
    assert set(aborted["exclusionReason"]) <= {"practice", "recalibrated"}
    assert camera.loc[~camera["practice"], "included"].all()
    assert camera["exclusionReason"].dropna().eq("practice").all()  # re-runs: only practice ones are excluded
    assert (t.loc[t["channel"] == "mouse", "attempt"] == 1).all()
    summary, _ = cross_check(data.logged, t)
    assert summary["mismatches"].sum() == 0
    assert not data.validations["inTrial"].any()
    session = data.sessions.iloc[0]
    assert session["startedTrials"] == session["plannedTrials"] == 57 and session["abortedAttempts"] == 38
