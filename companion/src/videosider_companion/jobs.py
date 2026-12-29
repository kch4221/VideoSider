from __future__ import annotations

import asyncio
import inspect
import shutil
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from .audio import JobCancelledError, download_and_extract_audio
from .cache import TranscriptCache
from .engines import transcribe_cloud_stt, transcribe_local_mlx
from .models import (
    CloudSttConfig,
    JobStateResponse,
    JobStatusType,
    SttEngineType,
    TranscribeRequest,
    TranscriptionResult,
)

ACTIVE_JOB_STATUSES: tuple[JobStatusType, ...] = (
    "queued",
    "resolving",
    "downloading",
    "converting",
    "transcribing",
)


def _supports_kwarg(fn: Callable[..., object], name: str) -> bool:
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return False
    return name in sig.parameters or any(
        p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
    )


@dataclass
class JobRecord:
    job_id: str
    status: JobStatusType = "queued"
    progress: int = 5
    message: str = "任务已入队"
    cached: bool = False
    error: str | None = None
    result: TranscriptionResult | None = None
    chunk_current: int | None = None
    chunk_total: int | None = None
    concurrency: int | None = None
    engine: SttEngineType = "local"
    platform: str = ""
    video_id: str = ""
    started_at: float = field(default_factory=time.monotonic)
    finished_at: float | None = None
    cancel_event: threading.Event = field(default_factory=threading.Event, repr=False)
    task: asyncio.Task[None] | None = field(default=None, repr=False)

    def is_active(self) -> bool:
        return self.status in ACTIVE_JOB_STATUSES and not self.cancel_event.is_set()

    def to_response(self) -> JobStateResponse:
        end_t = self.finished_at if self.finished_at is not None else time.monotonic()
        elapsed = round(max(0.0, end_t - self.started_at), 1)
        return JobStateResponse(
            job_id=self.job_id,
            status=self.status,
            progress=self.progress,
            message=self.message,
            cached=self.cached,
            error=self.error,
            result=self.result,
            chunk_current=self.chunk_current,
            chunk_total=self.chunk_total,
            concurrency=self.concurrency,
            elapsed_sec=elapsed,
            engine=self.engine,
        )


class JobManager:
    def __init__(
        self,
        cache: TranscriptCache,
        downloader: Callable[..., tuple[Path, float | None]] = download_and_extract_audio,
        local_transcriber: Callable[..., tuple[list, str | None]] = transcribe_local_mlx,
        cloud_transcriber: Callable[..., tuple[list, str | None]] = transcribe_cloud_stt,
    ) -> None:
        self.cache = cache
        self.downloader = downloader
        self.local_transcriber = local_transcriber
        self.cloud_transcriber = cloud_transcriber
        self._jobs: dict[str, JobRecord] = {}

    def get_job(self, job_id: str) -> JobStateResponse | None:
        rec = self._jobs.get(job_id)
        return rec.to_response() if rec else None

    def _find_active_job(
        self, platform: str, video_id: str, engine: SttEngineType | None = None
    ) -> JobRecord | None:
        for rec in self._jobs.values():
            if not rec.is_active():
                continue
            if rec.platform != platform or rec.video_id != video_id:
                continue
            if engine is not None and rec.engine != engine:
                continue
            return rec
        return None

    def cancel_job(self, job_id: str) -> JobStateResponse | None:
        rec = self._jobs.get(job_id)
        if rec is None:
            return None
        rec.cancel_event.set()
        if rec.status in ACTIVE_JOB_STATUSES:
            rec.status = "cancelled"
            rec.finished_at = time.monotonic()
            rec.error = None
            rec.message = "已取消语音转文字任务"
        return rec.to_response()

    async def start_job(self, req: TranscribeRequest) -> JobStateResponse:
        # 1. Deduplicate in-flight job for the exact same (platform, video_id, engine)
        if not req.force:
            existing = self._find_active_job(req.platform, req.video_id, req.engine)
            if existing is not None:
                return existing.to_response()
        else:
            # Forced re-run cancels any superseded active job for the same video
            for rec in list(self._jobs.values()):
                if rec.is_active() and rec.platform == req.platform and rec.video_id == req.video_id:
                    self.cancel_job(rec.job_id)

        job_id = f"job_{uuid.uuid4().hex[:12]}"

        # 2. Return immediately on disk cache hit unless force=True
        if not req.force:
            cached = self.cache.get(req.platform, req.video_id)
            if cached is not None:
                now = time.monotonic()
                rec = JobRecord(
                    job_id=job_id,
                    status="completed",
                    progress=100,
                    message="命中本地转写缓存",
                    cached=True,
                    result=cached,
                    engine=cached.engine,
                    platform=req.platform,
                    video_id=req.video_id,
                    started_at=now,
                    finished_at=now,
                )
                self._jobs[job_id] = rec
                return rec.to_response()

        rec = JobRecord(
            job_id=job_id,
            status="queued",
            progress=4,
            message="已创建转写任务，准备解析视频地址…",
            cached=False,
            engine=req.engine,
            platform=req.platform,
            video_id=req.video_id,
        )
        self._jobs[job_id] = rec
        rec.task = asyncio.create_task(self._run_job(rec, req))
        return rec.to_response()

    async def _run_job(self, rec: JobRecord, req: TranscribeRequest) -> None:
        temp_dir = Path(tempfile.mkdtemp(prefix="videosider_stt_"))
        try:
            if rec.cancel_event.is_set():
                raise JobCancelledError("任务已取消")

            rec.status = "resolving"
            rec.progress = 5
            rec.message = "正在解析视频地址…"

            def on_download_progress(stage: str, pct: int, msg: str) -> None:
                if rec.cancel_event.is_set():
                    raise JobCancelledError("任务已取消")
                if stage in ("resolving", "downloading", "converting"):
                    rec.status = stage  # type: ignore[assignment]
                rec.progress = max(rec.progress, min(35, int(pct)))
                rec.message = msg

            dl_kwargs: dict[str, object] = {}
            if _supports_kwarg(self.downloader, "progress_callback"):
                dl_kwargs["progress_callback"] = on_download_progress
            if _supports_kwarg(self.downloader, "cancel_event"):
                dl_kwargs["cancel_event"] = rec.cancel_event

            audio_path, duration = await asyncio.to_thread(
                self.downloader,
                req.url,
                temp_dir,
                req.cookies_browser,
                **dl_kwargs,
            )

            if rec.cancel_event.is_set():
                raise JobCancelledError("任务已取消")

            rec.status = "transcribing"
            rec.progress = max(rec.progress, 36)

            def on_transcribe_progress(
                pct: int,
                msg: str,
                chunk_current: int | None = None,
                chunk_total: int | None = None,
                concurrency: int | None = None,
            ) -> None:
                if rec.cancel_event.is_set():
                    raise JobCancelledError("任务已取消")
                rec.status = "transcribing"
                rec.progress = max(rec.progress, min(98, int(pct)))
                rec.message = msg
                if chunk_current is not None:
                    rec.chunk_current = chunk_current
                if chunk_total is not None:
                    rec.chunk_total = chunk_total
                if concurrency is not None:
                    rec.concurrency = concurrency

            if req.engine == "local":
                rec.message = f"正在使用本地 mlx-whisper ({req.local_model}) 转写…"
                local_kwargs: dict[str, object] = {}
                if _supports_kwarg(self.local_transcriber, "work_dir"):
                    local_kwargs["work_dir"] = temp_dir
                if _supports_kwarg(self.local_transcriber, "progress_callback"):
                    local_kwargs["progress_callback"] = on_transcribe_progress
                if _supports_kwarg(self.local_transcriber, "cancel_event"):
                    local_kwargs["cancel_event"] = rec.cancel_event

                segments, language = await asyncio.to_thread(
                    self.local_transcriber,
                    audio_path,
                    req.local_model,
                    req.language,
                    **local_kwargs,
                )
                source_label = "本地 mlx-whisper"
            else:
                cloud_cfg = req.cloud_config or CloudSttConfig()
                rec.message = f"正在使用云端 STT ({cloud_cfg.model}) 转写…"
                cloud_kwargs: dict[str, object] = {}
                if _supports_kwarg(self.cloud_transcriber, "progress_callback"):
                    cloud_kwargs["progress_callback"] = on_transcribe_progress
                if _supports_kwarg(self.cloud_transcriber, "cancel_event"):
                    cloud_kwargs["cancel_event"] = rec.cancel_event

                segments, language = await asyncio.to_thread(
                    self.cloud_transcriber,
                    audio_path,
                    temp_dir,
                    cloud_cfg,
                    req.language,
                    **cloud_kwargs,
                )
                source_label = f"云端 STT ({cloud_cfg.model})"

            if rec.cancel_event.is_set():
                raise JobCancelledError("任务已取消")

            result = TranscriptionResult(
                segments=segments,
                language=language,
                engine=req.engine,
                duration=duration,
                source_label=source_label,
            )
            self.cache.set(req.platform, req.video_id, result)

            rec.result = result
            rec.status = "completed"
            rec.progress = 100
            rec.finished_at = time.monotonic()
            rec.message = f"转写完成，共识别 {len(segments)} 条字幕"
        except (JobCancelledError, asyncio.CancelledError):
            rec.status = "cancelled"
            rec.finished_at = rec.finished_at or time.monotonic()
            rec.error = None
            rec.message = "已取消语音转文字任务"
        except Exception as exc:
            if rec.cancel_event.is_set():
                rec.status = "cancelled"
                rec.finished_at = rec.finished_at or time.monotonic()
                rec.error = None
                rec.message = "已取消语音转文字任务"
            else:
                rec.status = "failed"
                rec.progress = 100
                rec.finished_at = time.monotonic()
                rec.error = str(exc)
                rec.message = f"转写失败：{exc}"
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)
