from __future__ import annotations

import math
import os
import shutil
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse

from .models import TranscriptSegment

DEFAULT_MAX_CLOUD_BYTES = 20 * 1024 * 1024  # 20 MB

# Speech-optimized audio-only format selectors (~32-64 kbps Opus/M4A).
# Using `bestaudio[...]` (instead of `worstaudio`) preserves yt-dlp's default
# original-language preference on multi-audio-track YouTube videos while still
# shrinking 45-55 MiB stereo music streams down to ~15-21 MiB speech streams.
YOUTUBE_SPEECH_AUDIO_FORMAT = (
    "bestaudio[protocol^=http][abr<=55][abr>=32]/"
    "bestaudio[protocol^=http][abr<=72][abr>=32]/"
    "bestaudio[protocol^=http][abr<=96][abr>=24]/"
    "bestaudio[protocol^=http]/"
    "bestaudio/best"
)
GENERAL_SPEECH_AUDIO_FORMAT = (
    "bestaudio[abr<=72][abr>=32]/"
    "bestaudio[abr<=160][abr>=24]/"
    "bestaudio/best"
)


class JobCancelledError(RuntimeError):
    """Raised cooperatively inside yt-dlp hooks or ffmpeg steps when a job is cancelled."""


@dataclass
class AudioChunk:
    path: Path
    offset_seconds: float
    duration_seconds: float | None = None


def is_youtube_url(url: str) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower()
    except Exception:
        return False
    return host == "youtu.be" or host == "youtube.com" or host.endswith(".youtube.com")


def is_bilibili_url(url: str) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower()
    except Exception:
        return False
    return host == "bilibili.com" or host.endswith(".bilibili.com") or host == "b23.tv"


def build_speech_audio_format(url: str) -> str:
    """Select a speech-optimized audio-only format string (~32-64 kbps) with safe fallbacks."""
    if is_youtube_url(url):
        return YOUTUBE_SPEECH_AUDIO_FORMAT
    return GENERAL_SPEECH_AUDIO_FORMAT


def detect_js_runtimes() -> dict[str, dict[str, str]]:
    """Discover installed JS runtimes (deno/bun/node/quickjs) for yt-dlp EJS challenge solving."""
    home = Path.home()
    candidates: list[tuple[str, list[str]]] = [
        (
            "deno",
            [
                str(home / ".deno" / "bin" / "deno"),
                "/opt/homebrew/bin/deno",
                "/usr/local/bin/deno",
            ],
        ),
        (
            "bun",
            [
                str(home / ".bun" / "bin" / "bun"),
                "/opt/homebrew/bin/bun",
                "/usr/local/bin/bun",
            ],
        ),
        (
            "node",
            [
                "/opt/homebrew/bin/node",
                "/usr/local/bin/node",
                "/usr/bin/node",
            ],
        ),
        (
            "quickjs",
            [
                "/opt/homebrew/bin/qjs",
                "/usr/local/bin/qjs",
            ],
        ),
    ]

    found: dict[str, dict[str, str]] = {}
    for runtime_name, fallback_paths in candidates:
        bin_name = "qjs" if runtime_name == "quickjs" else runtime_name
        resolved = shutil.which(bin_name)
        if not resolved:
            for candidate in fallback_paths:
                if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
                    resolved = candidate
                    break
        if resolved:
            found[runtime_name] = {"path": resolved}
    return found


def should_force_ipv4(env: dict[str, str] | None = None) -> bool:
    """Return True when forcing IPv4 (`0.0.0.0`) is safe with the current proxy environment."""
    source_env = env if env is not None else os.environ
    for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        val = (source_env.get(key) or "").strip()
        if "://[" in val:
            # Explicit IPv6 proxy host literal — don't bind IPv4-only source_address
            return False
    return True


def build_ytdlp_common_opts(
    url: str,
    cookies_browser: str | None = None,
    *,
    enable_js: bool = True,
) -> dict[str, Any]:
    """Build baseline yt-dlp options avoiding IPv6 stalls and enabling EJS JS runtimes."""
    opts: dict[str, Any] = {
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "socket_timeout": 20,
        "retries": 3,
        "fragment_retries": 3,
        "concurrent_fragment_downloads": 4,
    }
    if should_force_ipv4():
        opts["source_address"] = "0.0.0.0"

    if enable_js and is_youtube_url(url):
        runtimes = detect_js_runtimes()
        if runtimes:
            opts["js_runtimes"] = runtimes
            opts["remote_components"] = ["ejs:github"]

    if cookies_browser and cookies_browser.strip():
        opts["cookiesfrombrowser"] = (cookies_browser.strip(),)

    return opts


def _format_download_progress_message(
    dl_pct: int,
    downloaded: float | None = None,
    total: float | None = None,
    speed: float | None = None,
) -> str:
    parts = [f"{dl_pct}%"]
    if (
        isinstance(downloaded, (int, float))
        and isinstance(total, (int, float))
        and total > 0
        and downloaded >= 0
    ):
        dl_mb = downloaded / (1024 * 1024)
        tot_mb = total / (1024 * 1024)
        parts.append(f"{dl_mb:.1f}/{tot_mb:.1f} MB")
    if isinstance(speed, (int, float)) and speed > 0:
        speed_mb = speed / (1024 * 1024)
        if speed_mb >= 0.1:
            parts.append(f"{speed_mb:.1f} MB/s")
        else:
            parts.append(f"{speed / 1024:.0f} KB/s")
    return f"正在下载音频 ({' · '.join(parts)})…"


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


def _check_cancelled(cancel_event: threading.Event | None) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise JobCancelledError("任务已取消")


def _run_cancellable_subprocess(
    cmd: list[str],
    cancel_event: threading.Event | None = None,
) -> tuple[int, str, str]:
    _check_cancelled(cancel_event)
    if cancel_event is None:
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        return proc.returncode, proc.stdout or "", proc.stderr or ""

    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        while proc.poll() is None:
            if cancel_event.is_set():
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=2)
                raise JobCancelledError("任务已取消")
            time.sleep(0.1)
        stdout, stderr = proc.communicate()
        return proc.returncode, stdout or "", stderr or ""
    except JobCancelledError:
        raise
    except Exception:
        if proc.poll() is None:
            proc.kill()
        raise


def _cleanup_partial_downloads(work_dir: Path) -> None:
    for p in work_dir.glob("source.*"):
        try:
            p.unlink(missing_ok=True)
        except OSError:
            pass


def download_and_extract_audio(
    url: str,
    work_dir: Path,
    cookies_browser: str | None = None,
    progress_callback: Callable[[str, int, str], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> tuple[Path, float | None]:
    """Download speech-optimized audio stream via yt-dlp and convert to 16 kHz mono MP3 via ffmpeg."""
    _check_cancelled(cancel_event)

    try:
        import yt_dlp  # type: ignore
    except ImportError as exc:
        raise RuntimeError("未安装 yt-dlp，请运行 uv sync 安装依赖") from exc

    if not shutil.which("ffmpeg"):
        raise RuntimeError("未检测到 ffmpeg，请先通过 Homebrew 安装 (brew install ffmpeg)")

    work_dir.mkdir(parents=True, exist_ok=True)
    raw_template = str(work_dir / "source.%(ext)s")

    last_dl_pct = -1
    last_emit_ts = 0.0

    def _ytdlp_hook(d: dict[str, Any]) -> None:
        nonlocal last_dl_pct, last_emit_ts
        _check_cancelled(cancel_event)
        if progress_callback is None:
            return
        status = d.get("status")
        if status == "downloading":
            downloaded = d.get("downloaded_bytes")
            total = d.get("total_bytes") or d.get("total_bytes_estimate")
            speed = d.get("speed")
            now = time.monotonic()
            if isinstance(downloaded, (int, float)) and isinstance(total, (int, float)) and total > 0:
                dl_pct = max(0, min(100, int((downloaded / total) * 100)))
                if dl_pct != last_dl_pct or (now - last_emit_ts) >= 0.4:
                    last_dl_pct = dl_pct
                    last_emit_ts = now
                    overall = 8 + int(dl_pct * 0.20)  # maps 0..100% -> 8..28%
                    msg = _format_download_progress_message(dl_pct, downloaded, total, speed)
                    progress_callback("downloading", overall, msg)
            elif last_dl_pct < 0 or (now - last_emit_ts) >= 0.6:
                last_dl_pct = max(0, last_dl_pct)
                last_emit_ts = now
                if isinstance(downloaded, (int, float)) and downloaded > 0:
                    dl_mb = downloaded / (1024 * 1024)
                    speed_part = (
                        f" · {speed / (1024 * 1024):.1f} MB/s"
                        if isinstance(speed, (int, float)) and speed >= 1024 * 100
                        else ""
                    )
                    progress_callback("downloading", 10, f"正在下载音频 ({dl_mb:.1f} MB{speed_part})…")
                else:
                    progress_callback("downloading", 9, "正在下载音频…")
        elif status == "finished":
            progress_callback("downloading", 28, "音频下载完成，准备转换格式…")

    base_opts = build_ytdlp_common_opts(url, cookies_browser=cookies_browser, enable_js=True)
    base_opts.update(
        {
            "format": build_speech_audio_format(url),
            "outtmpl": raw_template,
            "progress_hooks": [_ytdlp_hook],
        }
    )

    if progress_callback is not None:
        progress_callback("resolving", 6, "正在解析视频地址…")

    # On YouTube, try fast web+visionos clients first (avoids tv_samsung's 5s ad sleep
    # and skips HLS m3u8 manifest overhead). If that fails on an edge-case video, fall
    # back cleanly to yt-dlp's default player client list.
    attempt_extractor_args: list[dict[str, Any] | None]
    if is_youtube_url(url):
        attempt_extractor_args = [
            {"youtube": {"player_client": ["web", "visionos"], "skip": ["hls"]}},
            {"youtube": {"skip": ["hls"]}},
        ]
    else:
        attempt_extractor_args = [None]

    info_duration: float | None = None
    last_exc: Exception | None = None
    for idx, extractor_args in enumerate(attempt_extractor_args):
        _check_cancelled(cancel_event)
        ydl_opts = dict(base_opts)
        if extractor_args is not None:
            ydl_opts["extractor_args"] = extractor_args

        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(url, download=True)
                if isinstance(info, dict) and isinstance(info.get("duration"), (int, float)):
                    info_duration = float(info["duration"])
            last_exc = None
            break
        except JobCancelledError:
            raise
        except Exception as exc:
            _check_cancelled(cancel_event)
            last_exc = exc
            _cleanup_partial_downloads(work_dir)
            if idx + 1 < len(attempt_extractor_args):
                last_dl_pct = -1
                if progress_callback is not None:
                    progress_callback("resolving", 7, "正在切换备用线路解析视频地址…")
                continue
            raise

    if last_exc is not None:
        raise last_exc

    _check_cancelled(cancel_event)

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
    returncode, _stdout, stderr = _run_cancellable_subprocess(cmd, cancel_event=cancel_event)
    if returncode != 0 or not output_mp3.exists():
        raise RuntimeError(f"ffmpeg 音频转码失败: {stderr[-300:]}")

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


def convert_uploaded_audio_to_16k_wav(
    input_path: Path,
    output_path: Path,
) -> Path:
    """Convert a short uploaded voice recording (webm/ogg/mp4/m4a/wav) to 16 kHz mono 16-bit PCM WAV."""
    if not input_path.exists() or input_path.stat().st_size == 0:
        raise ValueError("音频文件为空，请重新录制")

    if not shutil.which("ffmpeg"):
        raise RuntimeError("未检测到 ffmpeg，请先通过 Homebrew 安装 (brew install ffmpeg)")

    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-y",
        "-i",
        str(input_path),
        "-vn",
        "-acodec",
        "pcm_s16le",
        "-ac",
        "1",
        "-ar",
        "16000",
        str(output_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=30)
    if proc.returncode != 0 or not output_path.exists() or output_path.stat().st_size <= 44:
        detail = (proc.stderr or "").strip()[-300:]
        raise ValueError(f"无法解析音频文件，请重新录制{f' ({detail})' if detail else ''}")

    return output_path
