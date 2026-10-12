"""Shared fixtures: TS golden outputs and small synthetic studies (generated once per session)."""

import json
from dataclasses import replace
from pathlib import Path

import pytest

from fewkey_analysis.load import load_logs
from fewkey_analysis.synth import SynthConfig, generate_study

GOLDEN = Path(__file__).resolve().parent / "golden"


def small_config(**overrides) -> SynthConfig:
    """A quick synthetic configuration: few participants, sparse pointer samples."""
    return replace(SynthConfig(), **{"participants": 3, "pointer_hz": 4.0, **overrides})


@pytest.fixture(scope="session")
def make_config():
    return small_config


@pytest.fixture(scope="session")
def ts_golden() -> dict:
    return json.loads((GOLDEN / "ts_golden.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="session")
def trial_cases() -> list[dict]:
    return json.loads((GOLDEN / "trial_cases.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="session")
def synth_dir(tmp_path_factory) -> Path:
    """Three synthetic participants (the third has a truncated second session)."""
    out = tmp_path_factory.mktemp("synth") / "logs"
    generate_study(out, small_config())
    return out


@pytest.fixture(scope="session")
def synth_data(synth_dir):
    return load_logs(synth_dir)


@pytest.fixture(scope="session")
def interrupted_dir(tmp_path_factory) -> Path:
    """One complete synthetic session with frequent pauses and LLM server outages."""
    out = tmp_path_factory.mktemp("interrupted") / "logs"
    generate_study(
        out,
        small_config(participants=1, sessions=1, pointer_hz=2.0, truncate_last_session=False, pause_p=0.3,
                     fallback_trial_p=0.3),  # fmt: skip
    )
    return out


@pytest.fixture(scope="session")
def interrupted_data(interrupted_dir):
    return load_logs(interrupted_dir)


@pytest.fixture(scope="session")
def synth_six(tmp_path_factory):
    """Six synthetic participants (one per channel order), loaded: enough for model fits."""
    out = tmp_path_factory.mktemp("synth6") / "logs"
    generate_study(out, small_config(participants=6, pointer_hz=2.0, truncate_last_session=False))
    return load_logs(out)
