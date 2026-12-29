from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, Field


PlatformType = Literal["youtube", "bilibili"]
SttEngineType = Literal["local", "cloud"]
JobStatusType = Literal[
    "queued",
    "resolving",
    "downloading",
    "converting",
    "transcribing",
    "completed",
    "failed",
    "cancelled",
]


class TranscriptSegment(BaseModel):
    start: float
    end: float
    text: str


class SubtitlesRequest(BaseModel):
    url: str
    video_id: str | None = None
    platform: PlatformType = "youtube"
    language: str | None = None
    cookies_browser: str | None = None


class SubtitlesResponse(BaseModel):
    found: bool
    segments: list[TranscriptSegment] = Field(default_factory=list)
    language: str | None = None
    is_auto: bool = False
    source_label: str = ""


class CloudSttConfig(BaseModel):
    base_url: str = Field(default="https://api.openai.com/v1")
    api_key: str = Field(default="")
    model: str = Field(default="whisper-1")


class TranscribeRequest(BaseModel):
    url: str
    video_id: str
    platform: PlatformType
    engine: SttEngineType = "local"
    language: str | None = None
    local_model: str = "mlx-community/whisper-large-v3-turbo"
    cloud_config: CloudSttConfig | None = None
    cookies_browser: str | None = None
    force: bool = False


class TranscriptionResult(BaseModel):
    segments: list[TranscriptSegment]
    language: str | None = None
    engine: SttEngineType
    duration: float | None = None
    source_label: str


class JobStateResponse(BaseModel):
    job_id: str
    status: JobStatusType
    progress: int = 0
    message: str = ""
    cached: bool = False
    error: str | None = None
    result: TranscriptionResult | None = None
    chunk_current: int | None = None
    chunk_total: int | None = None
    concurrency: int | None = None
    elapsed_sec: float = 0.0
    engine: SttEngineType | None = None


class DependencyStatus(BaseModel):
    available: bool
    version: str | None = None
    reason: str | None = None


class CacheStats(BaseModel):
    entries: int
    size_bytes: int


class HealthResponse(BaseModel):
    status: str = "ok"
    version: str
    platform: str
    machine: str
    python_version: str
    yt_dlp: DependencyStatus
    ffmpeg: DependencyStatus
    mlx_whisper: DependencyStatus
    cache: CacheStats


class AudioSttResponse(BaseModel):
    text: str
    segments: list[TranscriptSegment] = Field(default_factory=list)
    language: str | None = None
    engine: SttEngineType
    elapsed_ms: int


TtsProviderType = Literal["volcengine", "openai"]
TtsFormatType = Literal["mp3", "wav"]


class TtsSynthesizeRequest(BaseModel):
    text: str
    provider: TtsProviderType = "volcengine"
    base_url: str | None = None
    api_key: str = ""
    model: str | None = None
    voice: str | None = None
    speed: float = 1.0
    format: TtsFormatType = "mp3"
