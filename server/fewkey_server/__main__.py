"""``uv run python -m fewkey_server``: serve the API with one uvicorn worker and no auto-reload.

A reloader or a second worker would each load their own copy of the model into VRAM
(docs/research/llm-decoding.md section 5).
"""

from __future__ import annotations

import logging
import os

import uvicorn

from .app import create_app
from .config import load_settings


def main() -> None:
    # huggingface_hub copies instead of symlinking on Windows without Developer Mode, and warns
    # about it on every download; the copy is harmless.
    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    settings = load_settings()
    logging.getLogger("fewkey_server").info(
        "FewKey server on http://%s:%d (model=%s, device=%s, dtype=%s, format=%s)",
        settings.host,
        settings.port,
        settings.model or "auto",
        settings.device or "auto",
        settings.dtype or "auto",
        settings.format,
    )
    uvicorn.run(create_app(settings=settings), host=settings.host, port=settings.port, workers=1)


if __name__ == "__main__":
    main()
