from __future__ import annotations

import math
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

from .models import TranscriptSegment

DEFAULT_MAX_CLOUD_BYTES = 20 * 1024 * 1024  # 20 MB


@dataclass
class AudioChunk:
    path: Path
    offset_seconds: float
    duration_seconds: float | None = None


def check_ffmpeg() -> tuple[bool, str | None]:
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        return False, None
    try:
        proc = subprocess.run(
            [ffmpeg_bin, "-version"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        first_line = (proc.stdout or "").splitlines()[0].strip() if proc.stdout else None
        return proc.returncode == 0, first_line
    except Exception:
        return False, None


def get_audio_duration(audio_path: Path) -> float | None:
    ffprobe_bin = shutil.which("ffprobe")
    if ffprobe_bin:
        try:
            proc = subprocess.run(
                [
                    ffprobe_bin,
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration",
                    "-of",
                    "default=noprint_wrappers=1:nokey=1",
                    str(audio_path),
                ],
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                val = float(proc.stdout.strip())
                if math.isfinite(val) and val > 0:
                    return val
        except Exception:
            pass
    return None


def download_and_extract_audio(
    url: str,
    work_dir: Path,
    cookies_browser: str | None = None,
) -> tuple[Path, float | None]:
    """Download audio-only stream via yt-dlp and convert to 16 kHz mono MP3 via ffmpeg."""
    try:
        import yt_dlp  # type: ignore
    except ImportError as exc:
        raise RuntimeError("未安装 yt-dlp，请运行 uv sync 安装依赖") from exc

    if not shutil.which("ffmpeg"):
        raise RuntimeError("未检测到 ffmpeg，请先通过 Homebrew 安装 (brew install ffmpeg)")

    work_dir.mkdir(parents=True, exist_ok=True)
    raw_template = str(work_dir / "source.%(ext)s")

    ydl_opts: dict[str, object] = {
        "format": "bestaudio/best",
        "outtmpl": raw_template,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "retries": 2,
    }
    if cookies_browser and cookies_browser.strip():
        ydl_opts["cookiesfrombrowser"] = (cookies_browser.strip(),)

    info_duration: float | None = None
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(url, download=True)
        if isinstance(info, dict) and isinstance(info.get("duration"), (int, float)):
            info_duration = float(info["duration"])

    downloaded = [
        p
        for p in work_dir.glob("source.*")
        if p.is_file() and not p.name.endswith(".part")
    ]
    if not downloaded:
        raise RuntimeError("yt-dlp 未下载到音频文件，请检查视频链接或登录 Cookies 设置")

    source_file = downloaded[0]
    output_mp3 = work_dir / "audio_16k_mono.mp3"

    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(source_file),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-b:a",
        "64k",
        str(output_mp3),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0 or not output_mp3.exists():
        raise RuntimeError(f"ffmpeg 音频转码失败: {(proc.stderr or '')[-300:]}")

    # Remove raw downloaded file immediately to save disk space
    try:
        source_file.unlink(missing_ok=True)
    except OSError:
        pass

    duration = get_audio_duration(output_mp3) or info_duration
    return output_mp3, duration


def split_audio_if_needed(
    audio_path: Path,
    work_dir: Path,
    max_bytes: int = DEFAULT_MAX_CLOUD_BYTES,
    chunk_seconds: int = 600,
) -> list[AudioChunk]:
    """Split audio into chunks when file size exceeds max_bytes, preserving exact start offsets."""
    size = audio_path.stat().st_size
    total_duration = get_audio_duration(audio_path)

    if size <= max_bytes:
        return [AudioChunk(path=audio_path, offset_seconds=0.0, duration_seconds=total_duration)]

    if not shutil.which("ffmpeg"):
        raise RuntimeError("音频超过 20MB 需要分片，但系统未检测到 ffmpeg")

    chunks_dir = work_dir / "chunks"
    chunks_dir.mkdir(parents=True, exist_ok=True)

    # Calculate safe chunk duration if bitrate is high so every chunk stays well under max_bytes
    if total_duration and total_duration > 0:
        bytes_per_sec = max(1.0, size / total_duration)
        safe_seconds = int((max_bytes * 0.85) / bytes_per_sec)
        effective_chunk_seconds = max(30, min(chunk_seconds, safe_seconds))
    else:
        effective_chunk_seconds = chunk_seconds

    pattern = str(chunks_dir / "chunk_%04d.mp3")
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(audio_path),
        "-f",
        "segment",
        "-segment_time",
        str(effective_chunk_seconds),
        "-c",
        "copy",
        pattern,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg 分片音频失败: {(proc.stderr or '')[-300:]}")

    chunk_files = sorted(chunks_dir.glob("chunk_*.mp3"))
    if not chunk_files:
        raise RuntimeError("ffmpeg 未生成任何音频分片")

    chunks: list[AudioChunk] = []
    running_offset = 0.0
    for idx, cf in enumerate(chunk_files):
        dur = get_audio_duration(cf)
        chunks.append(
            AudioChunk(
                path=cf,
                offset_seconds=round(running_offset, 3),
                duration_seconds=dur,
            )
        )
        running_offset += dur if (dur and dur > 0) else float(effective_chunk_seconds)

    return chunks


def merge_chunk_segments(
    chunk_results: list[tuple[float, list[TranscriptSegment]]],
) -> list[TranscriptSegment]:
    """Offset each chunk's segments by its chunk start offset and return sorted normalized segments."""
    merged: list[TranscriptSegment] = []
    for offset, segments in chunk_results:
        for seg in segments:
            text = seg.text.strip()
            if not text:
                continue
            start = max(0.0, round(seg.start + offset, 2))
            end = max(start, round(seg.end + offset, 2))
            merged.append(TranscriptSegment(start=start, end=end, text=text))

    merged.sort(key=lambda s: s.start)
    return merged
