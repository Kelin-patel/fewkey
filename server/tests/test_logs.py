from __future__ import annotations

import json
from datetime import datetime

import pytest

from fewkey_server.logs import LogStore, sanitize_id, sanitize_kind, sanitize_name


@pytest.mark.parametrize(
    ("raw", "clean"),
    [
        ("P01", "P01"),
        ("../evil", "evil"),
        ("..\\..\\evil", "evil"),
        ("a/b", "a_b"),
        ("C:\\x", "C_x"),
        ("p 01", "p_01"),
        ("CON", "_CON"),
        ("nul", "_nul"),
        ("..", ""),
        ("x" * 100, "x" * 64),
    ],
)
def test_sanitize_id(raw, clean):
    assert sanitize_id(raw) == clean


def test_sanitize_kind_has_no_underscores():
    assert sanitize_kind("trial_end") == "trial-end"
    assert sanitize_kind("../trial") == "trial"


def test_save_writes_wrapper_under_root(tmp_path):
    store = LogStore(tmp_path)
    when = datetime(2026, 10, 5, 14, 3, 7, 123456)
    path = store.save("../evil", 2, "trial", "b0_c1_t3", {"x": [1, 2]}, now=when)
    assert path.resolve().is_relative_to(tmp_path.resolve())
    assert store.relative(path) == "evil/S2/20261005-140307-123456_trial_b0_c1_t3.json"
    record = json.loads(path.read_text(encoding="utf-8"))
    assert record["participantId"] == "evil"
    assert record["session"] == 2
    assert record["kind"] == "trial"
    assert record["name"] == "b0_c1_t3"
    assert record["payload"] == {"x": [1, 2]}
    assert datetime.fromisoformat(record["savedAt"]).tzinfo is not None
    assert not list(tmp_path.rglob("*.tmp"))


def test_same_timestamp_does_not_overwrite(tmp_path):
    store = LogStore(tmp_path)
    when = datetime(2026, 10, 5, 14, 3, 7, 1)
    a = store.save("P1", 1, "session", None, 1, now=when)
    b = store.save("P1", 1, "session", None, 2, now=when)
    assert a != b
    assert b.name == "20261005-140307-000001.1_session.json"
    c = store.save("P1", 1, "end-of-session", "x", 3, now=when)
    d = store.save("P1", 1, "end-of-session", "x", 4, now=when)
    assert d.name == "20261005-140307-000001.1_end-of-session_x.json"
    assert [json.loads(p.read_text())["payload"] for p in (a, b, c, d)] == [1, 2, 3, 4]
    # Ordered by (timestamp, collision counter, file name).
    assert [(e.kind, e.name) for e in store.list("P1")] == [
        ("end-of-session", "x"),
        ("session", None),
        ("end-of-session", "x"),
        ("session", None),
    ]


def test_rejects_identifiers_that_sanitise_to_nothing(tmp_path):
    store = LogStore(tmp_path)
    with pytest.raises(ValueError):
        store.save("..", 1, "trial", None, {})
    with pytest.raises(ValueError):
        store.save("P1", 1, "___", None, {})
    with pytest.raises(ValueError):
        store.save("P1", -1, "trial", None, {})


def test_rejects_non_json_payload(tmp_path):
    with pytest.raises(ValueError):
        LogStore(tmp_path).save("P1", 1, "trial", None, {"bad": float("nan")})
    assert not list(tmp_path.rglob("*.tmp"))


def test_stores_lone_surrogates_and_non_ascii_text(tmp_path):
    # Regression: JSON may carry a lone surrogate ("\ud800", e.g. a JS string sliced inside an
    # emoji). It used to fail the UTF-8 write (HTTP 422 on every retry) and leave a .tmp file.
    payload = {"ua": "x\ud800y", "note": "café 😀"}
    path = LogStore(tmp_path).save("P1", 1, "session", None, payload)
    assert json.loads(path.read_text(encoding="utf-8"))["payload"] == payload
    assert not list(tmp_path.rglob("*.tmp"))


def test_device_names_are_only_guarded_in_the_directory_name(tmp_path):
    # Regression: kind "con" used to become "_con", which broke the kind charset and hid the file
    # from list(); kind and name never form a whole path component, so they need no guard.
    assert sanitize_kind("con") == "con"
    assert sanitize_name("aux") == "aux"
    store = LogStore(tmp_path)
    path = store.save("nul", 1, "con", "aux", {}, now=datetime(2026, 1, 1, 9, 0, 0))
    assert store.relative(path) == "_nul/S1/20260101-090000-000000_con_aux.json"
    assert [(e.participantId, e.kind, e.name) for e in store.list()] == [("_nul", "con", "aux")]
    assert json.loads(path.read_text(encoding="utf-8"))["kind"] == "con"


def test_participant_filter_ignores_case(tmp_path):
    # Regression: on Windows "p01" is stored in an existing "P01" directory, and the filter "p01"
    # used to find nothing.
    store = LogStore(tmp_path)
    store.save("P01", 1, "trial", None, {}, now=datetime(2026, 1, 1, 9, 0, 0))
    store.save("p01", 1, "session", None, {}, now=datetime(2026, 1, 1, 9, 0, 1))
    store.save("P02", 1, "trial", None, {}, now=datetime(2026, 1, 1, 9, 0, 2))
    for query in ("p01", "P01"):
        assert sorted(e.kind for e in store.list(query)) == ["session", "trial"]


def test_list_parses_paths_and_filters(tmp_path):
    store = LogStore(tmp_path)
    store.save("P1", 1, "trial", "t1", {}, now=datetime(2026, 1, 1, 9, 0, 0))
    store.save("P1", 10, "session", None, {}, now=datetime(2026, 1, 2, 9, 0, 0))
    store.save("P1", 2, "session", None, {}, now=datetime(2026, 1, 2, 9, 0, 0))
    store.save("p2", 1, "trial", None, {}, now=datetime(2026, 1, 3, 9, 0, 0))
    (tmp_path / "P1" / "S1" / "notes.txt").write_text("ignored")
    entries = store.list()
    assert [(e.participantId, e.session, e.kind, e.name) for e in entries] == [
        ("P1", 1, "trial", "t1"),
        ("P1", 2, "session", None),  # sessions sort numerically: S2 before S10
        ("P1", 10, "session", None),
        ("p2", 1, "trial", None),  # participant ids sort ignoring case
    ]
    assert all(e.bytes > 0 for e in entries)
    assert [e.path for e in store.list("p2")] == ["p2/S1/20260103-090000-000000_trial.json"]
    assert LogStore(tmp_path / "missing").list() == []
