from __future__ import annotations

import asyncio
import importlib.metadata
import inspect
import platform
import re
import shutil
import sys
import tempfile
import time
from pathlib import Path
from typing import Callable

from fastapi import FastAPI, File, Form, HTTPException, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from . import __version__
from .audio import check_ffmpeg, convert_uploaded_audio_to_16k_wav
from .cache import TranscriptCache
from .jobs import JobManager
from .models import (
    AudioSttResponse,
    CloudSttConfig,
    DependencyStatus,
    HealthResponse,
    JobStateResponse,
    SttEngineType,
    SubtitlesRequest,
    SubtitlesResponse,
    TranscribeRequest,
    TranscriptSegment,
    TtsSynthesizeRequest,
)
from .subtitles import extract_subtitles
from .tts import TtsClientError, TtsDiskCache, synthesize_tts, synthesize_tts_with_cache

MAX_DIRECT_AUDIO_BYTES = 25 * 1024 * 1024  # 25 MB safety cap for short voice queries
_CJK_CHAR_RE = re.compile(r"[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]")


def _join_transcript_segments(segments: list[TranscriptSegment]) -> str:
    parts = [seg.text.strip() for seg in segments if seg.text and seg.text.strip()]
    if not parts:
        return ""
    out = parts[0]
    for nxt in parts[1:]:
        if _CJK_CHAR_RE.search(out[-1]) and _CJK_CHAR_RE.search(nxt[0]):
            out += nxt
        else:
            out += " " + nxt
    return out.strip()


def _supports_kwarg(fn: Callable[..., object], name: str) -> bool:
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return False
    return name in sig.parameters or any(
        p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
    )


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
    audio_converter: Callable[[Path, Path], Path] = convert_uploaded_audio_to_16k_wav,
    tts_cache_dir: Path | None = None,
    tts_synthesizer: Callable[[TtsSynthesizeRequest], tuple[bytes, str]] = synthesize_tts,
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

    if tts_cache_dir is None:
        tts_cache_dir = cache_dir.parent / "tts"

    cache = TranscriptCache(cache_dir)
    tts_cache = TtsDiskCache(tts_cache_dir)
    manager = job_manager or JobManager(cache=cache)
    app.state.cache = cache
    app.state.tts_cache = tts_cache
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

    @app.post("/api/stt/audio", response_model=AudioSttResponse)
    async def transcribe_direct_audio(
        file: UploadFile = File(...),
        engine: str = Form("local"),
        language: str | None = Form(None),
        local_model: str = Form("mlx-community/whisper-large-v3-turbo"),
        cloud_base_url: str | None = Form(None),
        cloud_api_key: str | None = Form(None),
        cloud_model: str | None = Form(None),
    ) -> AudioSttResponse:
        started_at = time.monotonic()

        normalized_engine = (engine or "local").strip().lower()
        if normalized_engine not in ("local", "cloud"):
            raise HTTPException(
                status_code=400,
                detail=f"不支持的 STT 引擎: {engine}（仅支持 local 或 cloud）",
            )
        typed_engine: SttEngineType = normalized_engine  # type: ignore[assignment]

        raw_bytes = await file.read()
        if not raw_bytes:
            raise HTTPException(status_code=400, detail="上传的音频文件为空，请重新录制")
        if len(raw_bytes) > MAX_DIRECT_AUDIO_BYTES:
            raise HTTPException(status_code=413, detail="语音文件过大（最大支持 25MB）")

        clean_language = language.strip() if language and language.strip() else None
        clean_local_model = (
            local_model.strip() if local_model and local_model.strip() else "mlx-community/whisper-large-v3-turbo"
        )

        cloud_cfg: CloudSttConfig | None = None
        if typed_engine == "cloud":
            api_key = (cloud_api_key or "").strip()
            if not api_key:
                raise HTTPException(
                    status_code=400,
                    detail="云端 STT 需要填写 API Key，请前往扩展设置完善配置",
                )
            cloud_cfg = CloudSttConfig(
                base_url=(cloud_base_url or "https://api.openai.com/v1").strip() or "https://api.openai.com/v1",
                api_key=api_key,
                model=(cloud_model or "whisper-1").strip() or "whisper-1",
            )

        orig_name = Path(file.filename or "recording.webm").name
        suffix = Path(orig_name).suffix.lower()
        if not suffix or not re.fullmatch(r"\.[a-z0-9]{1,8}", suffix):
            suffix = ".webm"

        temp_dir = Path(tempfile.mkdtemp(prefix="videosider_voice_"))
        try:
            raw_path = temp_dir / f"input{suffix}"
            wav_path = temp_dir / "voice_16k_mono.wav"
            raw_path.write_bytes(raw_bytes)

            try:
                converted_path = await asyncio.to_thread(audio_converter, raw_path, wav_path)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            except RuntimeError as exc:
                raise HTTPException(status_code=500, detail=str(exc)) from exc

            try:
                if typed_engine == "local":
                    local_kwargs: dict[str, object] = {}
                    if _supports_kwarg(manager.local_transcriber, "work_dir"):
                        local_kwargs["work_dir"] = temp_dir
                    segments, detected_lang = await asyncio.to_thread(
                        manager.local_transcriber,
                        converted_path,
                        clean_local_model,
                        clean_language,
                        **local_kwargs,
                    )
                else:
                    assert cloud_cfg is not None
                    segments, detected_lang = await asyncio.to_thread(
                        manager.cloud_transcriber,
                        converted_path,
                        temp_dir,
                        cloud_cfg,
                        clean_language,
                    )
            except Exception as exc:
                raise HTTPException(status_code=502, detail=str(exc)) from exc

            elapsed_ms = int(round((time.monotonic() - started_at) * 1000))
            text = _join_transcript_segments(segments)
            return AudioSttResponse(
                text=text,
                segments=segments,
                language=detected_lang,
                engine=typed_engine,
                elapsed_ms=max(0, elapsed_ms),
            )
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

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

    @app.post("/api/tts/synthesize")
    async def tts_synthesize(req: TtsSynthesizeRequest) -> Response:
        try:
            result = await asyncio.to_thread(
                synthesize_tts_with_cache,
                req,
                tts_cache,
                tts_synthesizer,
            )
        except TtsClientError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

        return Response(
            content=result.audio_bytes,
            media_type=result.media_type,
            headers={
                "X-TTS-Cache": "hit" if result.cache_hit else "miss",
                "Cache-Control": "no-store",
            },
        )

    @app.delete("/api/cache")
    async def clear_cache() -> dict[str, int]:
        cleared = cache.clear()
        return {"cleared": cleared}

    return app


app = create_app()
