"""HTTP API (ARCHITECTURE.md section 9). Every route is under ``/api``.

The model is loaded by the FastAPI lifespan in a background thread, so ``/api/health`` and the log
routes answer immediately while weights load (the first load from disk can take tens of seconds on
Windows). Until the scorer is ready, ``/api/score*`` return 503 and the web client's LLMDecoder
falls back to n-gram ranking. If loading fails, the server keeps running for log storage and
reports the error in ``/api/health``.

Handlers are plain ``def`` functions, so FastAPI runs them in its thread pool; the scorer's own lock
serialises model access.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from . import __version__
from .config import Settings, load_settings
from .interface import ScoreResult, Scorer
from .logs import LogStore

log = logging.getLogger(__name__)

#: The Vite dev server (``npm run dev``) and preview server (``npm run preview``).
CORS_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
]
#: /api/score conditions on at most this many of the most recent committed words. The web client
#: sends every committed word (ARCHITECTURE.md section 7), so a long free-typing text must not be
#: rejected; older words are dropped instead (that far back they barely affect the next word).
MAX_CONTEXT_WORDS = 256
MAX_RAW_CONTEXT_CHARS = 8192
MAX_CONTINUATION_CHARS = 256

Word = Annotated[str, StringConstraints(min_length=1, max_length=64, pattern=r"^\S+$")]
Continuation = Annotated[str, StringConstraints(min_length=1, max_length=MAX_CONTINUATION_CHARS)]


class ScoreRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    #: Committed words, lowercase, oldest first (may be empty). Only the last
    #: ``MAX_CONTEXT_WORDS`` are scored.
    context: list[Word]
    #: Candidate next words, lowercase. At most ``FEWKEY_MAX_CANDIDATES``.
    candidates: list[Word] = Field(min_length=1)


class ScoreRawRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    context: str = Field(max_length=MAX_RAW_CONTEXT_CHARS)
    continuations: list[Continuation] = Field(min_length=1)
    boundary: bool = True


class ScoreResponse(BaseModel):
    logprobs: list[float]
    model: str
    format: str
    elapsed_ms: float
    cache_hits: int


class HealthResponse(BaseModel):
    status: str
    model: str | None
    device: str | None
    dtype: str | None
    ready: bool
    version: str
    format: str
    max_candidates: int
    error: str | None = None


class LogUpload(BaseModel):
    model_config = ConfigDict(extra="forbid")
    participantId: str = Field(min_length=1, max_length=64)
    session: int = Field(ge=0, le=999)
    kind: str = Field(min_length=1, max_length=32)
    name: str | None = Field(default=None, max_length=64)
    payload: Any


class LogSaved(BaseModel):
    #: Path of the new file relative to the log directory, with forward slashes.
    saved: str


class LogEntry(BaseModel):
    path: str
    participantId: str
    session: int
    kind: str
    name: str | None
    bytes: int
    modified: str


@dataclass
class ModelState:
    scorer: Scorer | None = None
    error: str | None = None
    #: Resolved configuration of the model being loaded (reported by /api/health meanwhile).
    model: str | None = None
    device: str | None = None
    dtype: str | None = None


def _load_scorer(settings: Settings, state: ModelState) -> None:
    """Load and warm up the configured model (runs in a background thread)."""
    try:
        from .config import resolve_device, resolve_dtype, resolve_model
        from .scorer import LMScorer

        state.device = resolve_device(settings.device)
        state.model = resolve_model(settings.model, state.device)
        state.dtype = resolve_dtype(settings.dtype, state.device)
        log.info("loading %s on %s (%s) ...", state.model, state.device, state.dtype)
        scorer = LMScorer(state.model, device=state.device, dtype=state.dtype, format_name=settings.format)
        warm = scorer.warm_up()
        log.info(
            "model ready: %s on %s (%s), format %s, %d boundary tokens, load %.1f s, warm-up %.1f s",
            scorer.model_name,
            scorer.device,
            scorer.dtype,
            scorer.format_name,
            scorer.boundary_size,
            scorer.load_seconds,
            warm,
        )
        state.scorer = scorer
    except Exception as exc:  # keep serving /api/logs; report the failure via /api/health
        log.exception("model load failed")
        state.error = f"{type(exc).__name__}: {exc}"


def create_app(
    scorer: Scorer | None = None,
    log_dir: Path | None = None,
    settings: Settings | None = None,
) -> FastAPI:
    """Build the app. With ``scorer=None`` the configured model is loaded at startup."""
    settings = settings or load_settings()
    store = LogStore(log_dir if log_dir is not None else settings.log_dir)
    state = ModelState(scorer=scorer)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        if state.scorer is None:
            threading.Thread(
                target=_load_scorer, args=(settings, state), name="fewkey-model-load", daemon=True
            ).start()
        log.info("log directory: %s", store.root)
        yield

    app = FastAPI(title="FewKey server", version=__version__, lifespan=lifespan)
    app.state.fewkey_models = state
    app.state.fewkey_logs = store
    app.add_middleware(
        CORSMiddleware,
        allow_origins=CORS_ORIGINS,
        allow_methods=["GET", "POST"],
        allow_headers=["*"],
    )

    def ready_scorer() -> Scorer:
        if state.scorer is None:
            detail = f"model failed to load: {state.error}" if state.error else "model is loading"
            raise HTTPException(status_code=503, detail=detail)
        return state.scorer

    def check_count(n: int) -> None:
        if n > settings.max_candidates:
            raise HTTPException(
                status_code=422,
                detail=f"too many candidates: {n} > FEWKEY_MAX_CANDIDATES={settings.max_candidates}",
            )

    def respond(result: ScoreResult, model: str, fmt: str) -> ScoreResponse:
        return ScoreResponse(
            logprobs=result.logprobs,
            model=model,
            format=fmt,
            elapsed_ms=round(result.elapsed_ms, 3),
            cache_hits=result.cache_hits,
        )

    @app.get("/api/health")
    def health() -> HealthResponse:
        s = state.scorer
        return HealthResponse(
            status="ok",
            model=s.model_name if s else state.model or settings.model,
            device=s.device if s else state.device or settings.device,
            dtype=s.dtype if s else state.dtype or settings.dtype,
            ready=s is not None,
            version=__version__,
            format=s.format_name if s else settings.format,
            max_candidates=settings.max_candidates,
            error=state.error,
        )

    @app.post("/api/score")
    def score(req: ScoreRequest) -> ScoreResponse:
        s = ready_scorer()
        check_count(len(req.candidates))
        try:
            result = s.score_words(req.context[-MAX_CONTEXT_WORDS:], req.candidates)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return respond(result, s.model_name, s.format_name)

    @app.post("/api/score_raw")
    def score_raw(req: ScoreRawRequest) -> ScoreResponse:
        s = ready_scorer()
        check_count(len(req.continuations))
        try:
            result = s.score_raw(req.context, req.continuations, req.boundary)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return respond(result, s.model_name, "raw")

    @app.post("/api/logs")
    def save_log(upload: LogUpload) -> LogSaved:
        try:
            path = store.save(upload.participantId, upload.session, upload.kind, upload.name, upload.payload)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return LogSaved(saved=store.relative(path))

    @app.get("/api/logs")
    def list_logs(participantId: str | None = None) -> list[LogEntry]:
        return [LogEntry(**entry.as_dict()) for entry in store.list(participantId)]

    return app
