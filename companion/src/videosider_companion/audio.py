from __future__ import annotations

import math
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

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
    progress_callback: Callable[[str, int, str], None] | None = None,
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

    last_dl_pct = -1

    def _ytdlp_hook(d: dict[str, Any]) -> None:
        nonlocal last_dl_pct
        if progress_callback is None:
            return
        status = d.get("status")
        if status == "downloading":
            downloaded = d.get("downloaded_bytes")
            total = d.get("total_bytes") or d.get("total_bytes_estimate")
            if isinstance(downloaded, (int, float)) and isinstance(total, (int, float)) and total > 0:
                dl_pct = max(0, min(100, int((downloaded / total) * 100)))
                if dl_pct != last_dl_pct:
                    last_dl_pct = dl_pct
                    overall = 6 + int(dl_pct * 0.22)  # maps 0..100% -> 6..28%
                    progress_callback("downloading", overall, f"正在下载音频 ({dl_pct}%)…")
            elif last_dl_pct < 0:
                last_dl_pct = 0
                progress_callback("downloading", 10, "正在下载音频…")
        elif status == "finished":
            progress_callback("downloading", 28, "音频下载完成，准备转换格式…")

    ydl_opts: dict[str, object] = {
        "format": "bestaudio/best",
        "outtmpl": raw_template,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "retries": 2,
        "progress_hooks": [_ytdlp_hook],
    }
    if cookies_browser and cookies_browser.strip():
        ydl_opts["cookiesfrombrowser"] = (cookies_browser.strip(),)

    if progress_callback is not None:
        progress_callback("downloading", 6, "正在解析视频并下载音频…")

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

    if progress_callback is not None:
        progress_callback("converting", 31, "正在转换音频格式…")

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
    if progress_callback is not None:
        progress_callback("converting", 35, "音频准备完成，即将开始语音转写…")
    return output_mp3, duration


def split_audio_if_needed(
    audio_path: Path,
    work_dir: Path,
    max_bytes: int = DEFAULT_MAX_CLOUD_BYTES,
    chunk_seconds: int = 600,
    max_duration_seconds: float | None = None,
) -> list[AudioChunk]:
    """Split audio into chunks when file size exceeds max_bytes or duration exceeds max_duration_seconds."""
    size = audio_path.stat().st_size
    total_duration = get_audio_duration(audio_path)

    exceeds_size = size > max_bytes
    exceeds_duration = (
        max_duration_seconds is not None
        and total_duration is not None
        and total_duration > max_duration_seconds
    )

    if not exceeds_size and not exceeds_duration:
        return [AudioChunk(path=audio_path, offset_seconds=0.0, duration_seconds=total_duration)]

    if not shutil.which("ffmpeg"):
        reason = "超过单段时长限制" if exceeds_duration and not exceeds_size else "超过 20MB"
        raise RuntimeError(f"音频{reason}需要分片，但系统未检测到 ffmpeg")

    chunks_dir = work_dir / "chunks"
    chunks_dir.mkdir(parents=True, exist_ok=True)
    for stale in chunks_dir.glob("chunk_*"):
        try:
            stale.unlink(missing_ok=True)
        except OSError:
            pass

    target_chunk_seconds = chunk_seconds
    if max_duration_seconds is not None:
        target_chunk_seconds = min(target_chunk_seconds, max(10, int(max_duration_seconds)))

    # Calculate safe chunk duration if bitrate is high so every chunk stays well under max_bytes
    if exceeds_size and total_duration and total_duration > 0:
        bytes_per_sec = max(1.0, size / total_duration)
        safe_seconds = int((max_bytes * 0.85) / bytes_per_sec)
        min_floor = 10 if max_duration_seconds is not None and max_duration_seconds < 30 else 30
        effective_chunk_seconds = max(min_floor, min(target_chunk_seconds, safe_seconds))
    else:
        effective_chunk_seconds = max(10, target_chunk_seconds)

    suffix = audio_path.suffix.lower()
    if suffix == ".mp3":
        out_ext = "mp3"
        codec_args = ["-c", "copy"]
    elif suffix == ".wav":
        out_ext = "wav"
        codec_args = ["-acodec", "pcm_s16le", "-ac", "1", "-ar", "16000"]
    else:
        out_ext = "mp3"
        codec_args = ["-vn", "-ac", "1", "-ar", "16000", "-b:a", "64k"]

    pattern = str(chunks_dir / f"chunk_%04d.{out_ext}")
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(audio_path),
        "-f",
        "segment",
        "-segment_time",
        str(effective_chunk_seconds),
        "-reset_timestamps",
        "1",
        *codec_args,
        pattern,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg 分片音频失败: {(proc.stderr or '')[-300:]}")

    chunk_files = sorted(chunks_dir.glob(f"chunk_*.{out_ext}"))
    if not chunk_files:
        raise RuntimeError("ffmpeg 未生成任何音频分片")

    chunks: list[AudioChunk] = []
    running_offset = 0.0
    for cf in chunk_files:
        if cf.stat().st_size == 0:
            continue
        dur = get_audio_duration(cf)
        if dur is not None and dur < 0.05:
            continue
        chunks.append(
            AudioChunk(
                path=cf,
                offset_seconds=round(running_offset, 3),
                duration_seconds=dur,
            )
        )
        running_offset += dur if (dur and dur > 0) else float(effective_chunk_seconds)

    if not chunks:
        raise RuntimeError("ffmpeg 分片后未得到有效音频片段")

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
