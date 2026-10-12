"""Server configuration, read from ``FEWKEY_*`` environment variables (ARCHITECTURE.md section 9).

| Variable                 | Default                                   | Meaning                                  |
|--------------------------|-------------------------------------------|------------------------------------------|
| ``FEWKEY_MODEL``         | ``DEFAULT_GPU_MODEL`` on CUDA,            | Hugging Face repo id or local path       |
|                          | ``DEFAULT_CPU_MODEL`` on CPU              |                                          |
| ``FEWKEY_DEVICE``        | ``cuda`` if available, else ``cpu``       | torch device                             |
| ``FEWKEY_DTYPE``         | ``bfloat16`` on CUDA, ``float32`` on CPU  | weight / activation dtype                |
| ``FEWKEY_FORMAT``        | ``DEFAULT_FORMAT``                        | formatting variant (see formatting.py)   |
| ``FEWKEY_HOST``          | ``127.0.0.1``                             | bind address                             |
| ``FEWKEY_PORT``          | ``8765``                                  | bind port                                |
| ``FEWKEY_LOG_DIR``       | ``<repo>/data/logs``                      | where participant logs are written       |
| ``FEWKEY_MAX_CANDIDATES``| ``2048``                                  | max continuations per scoring request    |

``device``/``dtype``/``model`` may be left unresolved (``None``) here; :func:`resolve_device` and
friends fill them in once torch is imported, so that importing this module stays cheap (the API
tests run with a fake scorer and never import torch).
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

# Chosen by bench/benchmark.py (server/BENCHMARK.md): the most accurate model (ACD K=3 word top-1
# with oracle left context, format DEFAULT_FORMAT) whose warm p95 latency for 200 candidates stays
# within 60 ms on the RTX 5070 Ti Laptop GPU. SmolLM2-1.7B: 88.1% top-1, p95 35 ms; the other
# candidates are statistically tied on accuracy, and it has the most stable latency.
DEFAULT_GPU_MODEL = "HuggingFaceTB/SmolLM2-1.7B"
# CPU fallback recommended by docs/research/llm-decoding.md section 4 (best accuracy per ms on CPU;
# never quantise to int8, which cost 9 pp top-1 in the pilot).
DEFAULT_CPU_MODEL = "HuggingFaceTB/SmolLM2-135M"
# A one-line priming prefix plus standard casing; +1.2 pp K=3 top-1 over the bare document token
# (p = 0.016, paired McNemar) and +3.2 pp for Qwen3 (server/BENCHMARK.md).
DEFAULT_FORMAT = "prime-cap"

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_LOG_DIR = REPO_ROOT / "data" / "logs"

DTYPE_ALIASES = {
    "bf16": "bfloat16",
    "bfloat16": "bfloat16",
    "fp16": "float16",
    "float16": "float16",
    "half": "float16",
    "fp32": "float32",
    "float32": "float32",
    "float": "float32",
}


@dataclass(frozen=True)
class Settings:
    model: str | None
    device: str | None
    dtype: str | None
    format: str
    host: str
    port: int
    log_dir: Path
    max_candidates: int


def _env(name: str) -> str | None:
    value = os.environ.get(name, "").strip()
    return value or None


def _env_int(name: str, default: int) -> int:
    raw = _env(name)
    if raw is None:
        return default
    try:
        return int(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be an integer, got {raw!r}") from exc


def normalize_dtype(name: str) -> str:
    """Map user spellings (``bf16``, ``fp32``...) to a torch dtype attribute name."""
    try:
        return DTYPE_ALIASES[name.strip().lower()]
    except KeyError as exc:
        raise ValueError(f"unsupported dtype {name!r}; use one of {sorted(set(DTYPE_ALIASES))}") from exc


def load_settings() -> Settings:
    """Read the environment. Unset model/device/dtype stay ``None`` (resolved at model load)."""
    dtype = _env("FEWKEY_DTYPE")
    max_candidates = _env_int("FEWKEY_MAX_CANDIDATES", 2048)
    if max_candidates < 1:
        raise ValueError("FEWKEY_MAX_CANDIDATES must be >= 1")
    return Settings(
        model=_env("FEWKEY_MODEL"),
        device=_env("FEWKEY_DEVICE"),
        dtype=normalize_dtype(dtype) if dtype else None,
        format=_env("FEWKEY_FORMAT") or DEFAULT_FORMAT,
        host=_env("FEWKEY_HOST") or "127.0.0.1",
        port=_env_int("FEWKEY_PORT", 8765),
        log_dir=Path(_env("FEWKEY_LOG_DIR") or DEFAULT_LOG_DIR),
        max_candidates=max_candidates,
    )


def resolve_device(device: str | None) -> str:
    import torch

    if device is None:
        return "cuda" if torch.cuda.is_available() else "cpu"
    if device.startswith("cuda") and not torch.cuda.is_available():
        raise RuntimeError(f"FEWKEY_DEVICE={device!r} but torch.cuda.is_available() is False")
    return device


def resolve_dtype(dtype: str | None, device: str) -> str:
    """bf16 on CUDA (Blackwell has native bf16), fp32 on CPU (bf16 matmuls are slow on most CPUs)."""
    if dtype is not None:
        return normalize_dtype(dtype)
    return "bfloat16" if device.startswith("cuda") else "float32"


def resolve_model(model: str | None, device: str) -> str:
    if model is not None:
        return model
    return DEFAULT_GPU_MODEL if device.startswith("cuda") else DEFAULT_CPU_MODEL
