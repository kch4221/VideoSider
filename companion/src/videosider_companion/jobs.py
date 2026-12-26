from __future__ import annotations

import asyncio
import shutil
import tempfile
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from .audio import download_and_extract_audio
from .cache import TranscriptCache
from .engines import transcribe_cloud_stt, transcribe_local_mlx
from .models import (
    CloudSttConfig,
    JobStateResponse,
    JobStatusType,
    TranscribeRequest,
    TranscriptionResult,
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
    task: asyncio.Task[None] | None = field(default=None, repr=False)

    def to_response(self) -> JobStateResponse:
        return JobStateResponse(
            job_id=self.job_id,
            status=self.status,
            progress=self.progress,
            message=self.message,
            cached=self.cached,
            error=self.error,
            result=self.result,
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

    async def start_job(self, req: TranscribeRequest) -> JobStateResponse:
        job_id = f"job_{uuid.uuid4().hex[:12]}"

        # Return immediately on disk cache hit unless force=True
        if not req.force:
            cached = self.cache.get(req.platform, req.video_id)
            if cached is not None:
                rec = JobRecord(
                    job_id=job_id,
                    status="completed",
                    progress=100,
                    message="命中本地转写缓存",
                    cached=True,
                    result=cached,
                )
                self._jobs[job_id] = rec
                return rec.to_response()

        rec = JobRecord(
            job_id=job_id,
            status="queued",
            progress=8,
            message="已创建转写任务，准备下载音频...",
            cached=False,
        )
        self._jobs[job_id] = rec
        rec.task = asyncio.create_task(self._run_job(rec, req))
        return rec.to_response()

    async def _run_job(self, rec: JobRecord, req: TranscribeRequest) -> None:
        temp_dir = Path(tempfile.mkdtemp(prefix="videosider_stt_"))
        try:
            rec.status = "downloading"
            rec.progress = 20
            rec.message = "正在通过 yt-dlp 与 ffmpeg 提取视频音频..."

            audio_path, duration = await asyncio.to_thread(
                self.downloader,
                req.url,
                temp_dir,
                req.cookies_browser,
            )

            rec.status = "transcribing"
            rec.progress = 55

            if req.engine == "local":
                rec.message = f"正在使用本地 mlx-whisper ({req.local_model}) 转写..."
                segments, language = await asyncio.to_thread(
                    self.local_transcriber,
                    audio_path,
                    req.local_model,
                    req.language,
                )
                source_label = "本地 mlx-whisper"
            else:
                cloud_cfg = req.cloud_config or CloudSttConfig()
                rec.message = f"正在使用云端 STT ({cloud_cfg.model}) 转写..."
                segments, language = await asyncio.to_thread(
                    self.cloud_transcriber,
                    audio_path,
                    temp_dir,
                    cloud_cfg,
                    req.language,
                )
                source_label = f"云端 STT ({cloud_cfg.model})"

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
            rec.message = f"转写完成，共识别 {len(segments)} 条字幕"
        except Exception as exc:
            rec.status = "failed"
            rec.progress = 100
            rec.error = str(exc)
            rec.message = f"转写失败：{exc}"
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)
