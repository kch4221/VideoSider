from __future__ import annotations

import asyncio
import importlib.metadata
import platform
import sys
from pathlib import Path
from typing import Callable

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from . import __version__
from .audio import check_ffmpeg
from .cache import TranscriptCache
from .jobs import JobManager
from .models import (
    DependencyStatus,
    HealthResponse,
    JobStateResponse,
    SubtitlesRequest,
    SubtitlesResponse,
    TranscribeRequest,
)
from .subtitles import extract_subtitles


def _check_yt_dlp() -> DependencyStatus:
    try:
        import yt_dlp  # type: ignore

        ver = getattr(getattr(yt_dlp, "version", None), "__version__", None)
        return DependencyStatus(available=True, version=ver)
    except ImportError as exc:
        return DependencyStatus(available=False, reason=str(exc))


def _check_mlx_whisper() -> DependencyStatus:
    try:
        import mlx_whisper  # type: ignore  # noqa: F401

        try:
            ver = importlib.metadata.version("mlx-whisper")
        except importlib.metadata.PackageNotFoundError:
            ver = None
        return DependencyStatus(available=True, version=ver)
    except ImportError as exc:
        return DependencyStatus(available=False, reason=str(exc))


def create_app(
    cache_dir: Path | None = None,
    job_manager: JobManager | None = None,
    subtitle_extractor: Callable[..., SubtitlesResponse] = extract_subtitles,
) -> FastAPI:
    app = FastAPI(title="VideoSider Local STT Companion", version=__version__)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    if cache_dir is None:
        # Default: companion/.cache/transcripts relative to repo companion directory
        companion_root = Path(__file__).resolve().parents[2]
        cache_dir = companion_root / ".cache" / "transcripts"

    cache = TranscriptCache(cache_dir)
    manager = job_manager or JobManager(cache=cache)
    app.state.cache = cache
    app.state.job_manager = manager

    @app.get("/health", response_model=HealthResponse)
    async def health() -> HealthResponse:
        ffmpeg_ok, ffmpeg_ver = check_ffmpeg()
        return HealthResponse(
            status="ok",
            version=__version__,
            platform=platform.system(),
            machine=platform.machine(),
            python_version=sys.version.split()[0],
            yt_dlp=_check_yt_dlp(),
            ffmpeg=DependencyStatus(available=ffmpeg_ok, version=ffmpeg_ver),
            mlx_whisper=_check_mlx_whisper(),
            cache=cache.stats(),
        )

    @app.post("/api/subtitles", response_model=SubtitlesResponse)
    async def get_subtitles(req: SubtitlesRequest) -> SubtitlesResponse:
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(
                    subtitle_extractor,
                    req.url,
                    req.platform,
                    req.language,
                    req.cookies_browser,
                ),
                timeout=15.0,
            )
        except Exception:
            return SubtitlesResponse(found=False, segments=[])

    @app.post("/api/transcribe", response_model=JobStateResponse)
    async def transcribe(req: TranscribeRequest) -> JobStateResponse:
        return await manager.start_job(req)

    @app.get("/api/jobs/{job_id}", response_model=JobStateResponse)
    async def get_job(job_id: str) -> JobStateResponse:
        job = manager.get_job(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail=f"Job not found: {job_id}")
        return job

    @app.post("/api/jobs/{job_id}/cancel", response_model=JobStateResponse)
    async def cancel_job_post(job_id: str) -> JobStateResponse:
        job = manager.cancel_job(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail=f"Job not found: {job_id}")
        return job

    @app.delete("/api/jobs/{job_id}", response_model=JobStateResponse)
    async def cancel_job_delete(job_id: str) -> JobStateResponse:
        job = manager.cancel_job(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail=f"Job not found: {job_id}")
        return job

    @app.delete("/api/cache")
    async def clear_cache() -> dict[str, int]:
        cleared = cache.clear()
        return {"cleared": cleared}

    return app


app = create_app()
