"""API tests with a fake scorer (no model), plus one test of the model-load failure path."""

from __future__ import annotations

import json
import time
from collections.abc import Sequence
from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from fewkey_server import __version__
from fewkey_server.app import MAX_CONTEXT_WORDS, create_app
from fewkey_server.config import load_settings
from fewkey_server.interface import ScoreResult


class FakeScorer:
    """Deterministic stand-in: the score of a word is minus its length."""

    model_name = "fake/model"
    device = "cpu"
    dtype = "float32"
    format_name = "doc-cap"

    def __init__(self) -> None:
        self.calls: list[tuple] = []

    def score_words(self, context_words: Sequence[str], candidates: Sequence[str]) -> ScoreResult:
        self.calls.append(("words", list(context_words), list(candidates)))
        return ScoreResult([-float(len(c)) for c in candidates], cache_hits=1, elapsed_ms=0.5)

    def score_raw(self, context: str, continuations: Sequence[str], boundary: bool = True) -> ScoreResult:
        self.calls.append(("raw", context, list(continuations), boundary))
        if any("!" in c for c in continuations):
            raise ValueError("bad continuation")
        return ScoreResult([-1.0] * len(continuations), cache_hits=0, elapsed_ms=0.25)


@pytest.fixture
def settings(tmp_path: Path):
    return replace(load_settings(), log_dir=tmp_path / "logs", max_candidates=8)


@pytest.fixture
def fake() -> FakeScorer:
    return FakeScorer()


@pytest.fixture
def client(fake, settings):
    with TestClient(create_app(scorer=fake, settings=settings)) as c:
        yield c


def test_health(client):
    body = client.get("/api/health").json()
    assert body == {
        "status": "ok",
        "model": "fake/model",
        "device": "cpu",
        "dtype": "float32",
        "ready": True,
        "version": __version__,
        "format": "doc-cap",
        "max_candidates": 8,
        "error": None,
    }


def test_score(client, fake):
    r = client.post("/api/score", json={"context": ["my", "watch"], "candidates": ["fell", "is"]})
    assert r.status_code == 200
    assert r.json() == {
        "logprobs": [-4.0, -2.0],
        "model": "fake/model",
        "format": "doc-cap",
        "elapsed_ms": 0.5,
        "cache_hits": 1,
    }
    assert fake.calls == [("words", ["my", "watch"], ["fell", "is"])]


def test_score_allows_empty_context(client):
    assert client.post("/api/score", json={"context": [], "candidates": ["a"]}).status_code == 200


def test_long_context_is_truncated_not_rejected(client, fake):
    # Regression: the composer sends every committed word, so a free-typing text longer than
    # MAX_CONTEXT_WORDS used to get 422 on every request (permanent n-gram fallback).
    words = [f"w{i}" for i in range(MAX_CONTEXT_WORDS + 44)]
    r = client.post("/api/score", json={"context": words, "candidates": ["a"]})
    assert r.status_code == 200
    assert fake.calls == [("words", words[-MAX_CONTEXT_WORDS:], ["a"])]


@pytest.mark.parametrize(
    "body",
    [
        {"context": [], "candidates": []},  # no candidates
        {"context": [], "candidates": ["w"] * 9},  # more than max_candidates (8)
        {"context": [], "candidates": [""]},  # empty word
        {"context": [], "candidates": ["two words"]},  # whitespace inside a word
        {"context": ["ok", " "], "candidates": ["a"]},
        {"context": [], "candidates": ["x" * 65]},  # word too long
        {"candidates": ["a"]},  # context missing
        {"context": "my watch", "candidates": ["a"]},  # context must be a list
        {"context": [], "candidates": ["a"], "continuations": ["b"]},  # unknown field
    ],
)
def test_score_validation(client, fake, body):
    assert client.post("/api/score", json=body).status_code == 422
    assert fake.calls == []


def test_score_raw(client, fake):
    r = client.post("/api/score_raw", json={"context": "Hello", "continuations": [" world"], "boundary": False})
    assert r.status_code == 200
    assert r.json()["format"] == "raw"
    assert fake.calls == [("raw", "Hello", [" world"], False)]
    # boundary defaults to true
    client.post("/api/score_raw", json={"context": "", "continuations": ["Hi"]})
    assert fake.calls[-1] == ("raw", "", ["Hi"], True)


def test_score_raw_validation(client):
    assert client.post("/api/score_raw", json={"context": "", "continuations": []}).status_code == 422
    assert client.post("/api/score_raw", json={"context": "", "continuations": [""]}).status_code == 422
    too_many = {"context": "", "continuations": ["a"] * 9}
    assert client.post("/api/score_raw", json=too_many).status_code == 422
    # A ValueError from the scorer becomes a 422 with its message.
    r = client.post("/api/score_raw", json={"context": "", "continuations": ["!"]})
    assert r.status_code == 422
    assert r.json()["detail"] == "bad continuation"


def test_cors_allows_the_vite_dev_server(client):
    r = client.options(
        "/api/score",
        headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "POST"},
    )
    assert r.headers["access-control-allow-origin"] == "http://localhost:5173"
    r = client.get("/api/health", headers={"Origin": "http://evil.example"})
    assert "access-control-allow-origin" not in r.headers


def test_logs_roundtrip_and_sanitisation(client, settings):
    upload = {
        "participantId": "../evil",
        "session": 1,
        "kind": "trial",
        "name": "b0/c1",
        "payload": {"events": [{"t": 1.5, "type": "key"}]},
    }
    r = client.post("/api/logs", json=upload)
    assert r.status_code == 200
    saved = r.json()["saved"]
    assert saved.startswith("evil/S1/") and saved.endswith("_trial_b0_c1.json")
    path = settings.log_dir / saved
    assert path.resolve().is_relative_to(settings.log_dir.resolve())
    record = json.loads(path.read_text(encoding="utf-8"))
    assert record["payload"] == upload["payload"]
    assert record["participantId"] == "evil"

    client.post("/api/logs", json={"participantId": "P2", "session": 2, "kind": "session", "payload": None})
    listing = client.get("/api/logs").json()
    assert [(e["participantId"], e["session"], e["kind"], e["name"]) for e in listing] == [
        ("evil", 1, "trial", "b0_c1"),
        ("P2", 2, "session", None),
    ]
    assert listing[0]["path"] == saved
    only = client.get("/api/logs", params={"participantId": "P2"}).json()
    assert [e["participantId"] for e in only] == ["P2"]
    assert not list(settings.log_dir.parent.glob("evil*"))  # nothing escaped the log dir


def test_logs_accept_any_json_text(client, settings):
    # Regression: a lone surrogate escape is valid JSON but used to be rejected with 422.
    body = r'{"participantId": "P1", "session": 1, "kind": "session", "payload": {"ua": "a\ud83db"}}'
    r = client.post("/api/logs", content=body, headers={"content-type": "application/json"})
    assert r.status_code == 200
    record = json.loads((settings.log_dir / r.json()["saved"]).read_text(encoding="utf-8"))
    assert record["payload"] == {"ua": "a\ud83db"}


@pytest.mark.parametrize(
    "body",
    [
        {"participantId": "..", "session": 1, "kind": "trial", "payload": {}},  # empty once sanitised
        {"participantId": "P1", "session": -1, "kind": "trial", "payload": {}},
        {"participantId": "P1", "session": 1, "kind": "trial"},  # payload missing
        {"participantId": "", "session": 1, "kind": "trial", "payload": {}},
        {"participantId": "P1", "session": "one", "kind": "trial", "payload": {}},
    ],
)
def test_logs_validation(client, settings, body):
    assert client.post("/api/logs", json=body).status_code == 422
    assert not settings.log_dir.exists() or not any(settings.log_dir.rglob("*.json"))


def test_failed_model_load_keeps_log_storage_working(settings, tmp_path):
    broken = replace(settings, model=str(tmp_path / "no-such-model"), device="cpu")
    with TestClient(create_app(settings=broken)) as c:
        deadline = time.monotonic() + 120
        while (health := c.get("/api/health").json())["error"] is None:
            assert time.monotonic() < deadline, "model loader never finished"
            time.sleep(0.1)
        assert health["ready"] is False
        assert (health["model"], health["device"], health["dtype"]) == (broken.model, "cpu", "float32")
        r = c.post("/api/score", json={"context": [], "candidates": ["a"]})
        assert r.status_code == 503
        assert "failed to load" in r.json()["detail"]
        upload = {"participantId": "P1", "session": 1, "kind": "x", "payload": 1}
        assert c.post("/api/logs", json=upload).status_code == 200
