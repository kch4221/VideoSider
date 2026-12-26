from __future__ import annotations

import inspect
import re
from pathlib import Path
from typing import Any, Callable

import httpx

from .audio import (
    DEFAULT_MAX_CLOUD_BYTES,
    merge_chunk_segments,
    split_audio_if_needed,
)
from .models import CloudSttConfig, TranscriptSegment
from .volcengine_asr import (
    VOLCENGINE_SAUC_CHUNK_SECONDS,
    is_volcengine_ark_stt,
    transcribe_volcengine_sauc_chunk,
)

LOCAL_MLX_CHUNK_SECONDS = 120


def _emit_progress(
    callback: Callable[..., None] | None,
    pct: int,
    message: str,
    chunk_current: int | None = None,
    chunk_total: int | None = None,
) -> None:
    if callback is None:
        return
    try:
        sig = inspect.signature(callback)
        params = list(sig.parameters.values())
        accepts_four = len(params) >= 4 or any(
            p.kind == inspect.Parameter.VAR_POSITIONAL for p in params
        )
        if accepts_four:
            callback(pct, message, chunk_current, chunk_total)
        else:
            callback(pct, message)
    except (TypeError, ValueError):
        callback(pct, message)


def build_cloud_stt_url(base_url: str) -> str:
    clean = (base_url or "https://api.openai.com/v1").strip().rstrip("/")
    if clean.endswith("/audio/transcriptions"):
        return clean
    if re.search(r"/v\d+(?:alpha|beta)?$", clean, re.IGNORECASE):
        return f"{clean}/audio/transcriptions"
    return f"{clean}/v1/audio/transcriptions"


def parse_cloud_stt_response(
    payload: Any,
    fallback_duration: float | None = None,
) -> tuple[list[TranscriptSegment], str | None]:
    """Parse OpenAI verbose_json, json, or Volcengine/Ark-style utterance schemas into segments."""
    if isinstance(payload, str):
        text = payload.strip()
        if not text:
            return [], None
        return [TranscriptSegment(start=0.0, end=fallback_duration or 5.0, text=text)], None

    if not isinstance(payload, dict):
        return [], None

    language = payload.get("language") if isinstance(payload.get("language"), str) else None
    segments: list[TranscriptSegment] = []

    # Schema 1: OpenAI verbose_json -> {"segments": [{"start": 0.0, "end": 2.4, "text": "..."}]}
    raw_segments = payload.get("segments")
    if isinstance(raw_segments, list) and raw_segments:
        for item in raw_segments:
            if not isinstance(item, dict):
                continue
            text = str(item.get("text", "")).strip()
            if not text:
                continue
            start = float(item.get("start", 0.0))
            end = float(item.get("end", max(start, start + 2.0)))
            segments.append(TranscriptSegment(start=max(0.0, start), end=max(start, end), text=text))
        if segments:
            return segments, language

    # Schema 2: Utterance-based ASR (e.g., Doubao / Volcengine style: utterances or result.utterances)
    result_obj = payload.get("result") if isinstance(payload.get("result"), dict) else None
    utterances = payload.get("utterances") or (result_obj.get("utterances") if result_obj else None)
    if isinstance(utterances, list) and utterances:
        for utt in utterances:
            if not isinstance(utt, dict):
                continue
            text = str(utt.get("text", "")).strip()
            if not text:
                continue
            raw_start = utt.get("start_time", utt.get("start", 0.0))
            raw_end = utt.get("end_time", utt.get("end", raw_start))
            start_f = float(raw_start)
            end_f = float(raw_end)
            # Detect millisecond units (start_time/end_time in Doubao ASR are typically ms)
            if "start_time" in utt or "end_time" in utt:
                start_f /= 1000.0
                end_f /= 1000.0
            segments.append(
                TranscriptSegment(
                    start=max(0.0, round(start_f, 2)),
                    end=max(round(start_f, 2), round(end_f, 2)),
                    text=text,
                )
            )
        if segments:
            return segments, language

    # Schema 3: OpenAI json -> {"text": "..."} or {"result": {"text": "..."}}
    plain_text = payload.get("text")
    if not isinstance(plain_text, str) and result_obj:
        plain_text = result_obj.get("text")
    if isinstance(plain_text, str) and plain_text.strip():
        dur = float(payload.get("duration")) if isinstance(payload.get("duration"), (int, float)) else (fallback_duration or 5.0)
        return [TranscriptSegment(start=0.0, end=max(0.0, round(dur, 2)), text=plain_text.strip())], language

    return [], language


def _run_mlx_whisper_single(
    mlx_whisper_mod: Any,
    audio_path: Path,
    model_name: str,
    language: str | None = None,
) -> tuple[list[TranscriptSegment], str | None]:
    kwargs: dict[str, Any] = {
        "path_or_hf_repo": model_name or "mlx-community/whisper-large-v3-turbo",
    }
    if language and language.strip():
        kwargs["language"] = language.strip()

    try:
        result = mlx_whisper_mod.transcribe(str(audio_path), **kwargs)
    except Exception as exc:
        raise RuntimeError(
            f"mlx-whisper 转写失败（模型 {kwargs['path_or_hf_repo']}，首次使用会自动从 HuggingFace 下载模型权重）：{exc}"
        ) from exc

    detected_lang = result.get("language") if isinstance(result, dict) else None
    raw_segments = result.get("segments", []) if isinstance(result, dict) else []

    segments: list[TranscriptSegment] = []
    for seg in raw_segments:
        if not isinstance(seg, dict):
            continue
        text = str(seg.get("text", "")).strip()
        if not text:
            continue
        start = max(0.0, round(float(seg.get("start", 0.0)), 2))
        end = max(start, round(float(seg.get("end", start + 2.0)), 2))
        segments.append(TranscriptSegment(start=start, end=end, text=text))

    if not segments and isinstance(result, dict) and isinstance(result.get("text"), str) and result["text"].strip():
        segments.append(TranscriptSegment(start=0.0, end=5.0, text=result["text"].strip()))

    return segments, detected_lang


def transcribe_local_mlx(
    audio_path: Path,
    model_name: str = "mlx-community/whisper-large-v3-turbo",
    language: str | None = None,
    work_dir: Path | None = None,
    progress_callback: Callable[..., None] | None = None,
    chunk_seconds: int = LOCAL_MLX_CHUNK_SECONDS,
) -> tuple[list[TranscriptSegment], str | None]:
    """Run local mlx-whisper transcription on Apple Silicon, chunking long audio for live progress."""
    try:
        import mlx_whisper  # type: ignore
    except ImportError as exc:
        raise RuntimeError(
            "当前环境未安装 mlx-whisper（仅支持 Apple Silicon macOS）。请确认使用 Apple Silicon Python 并执行 uv sync。"
        ) from exc

    if work_dir is not None:
        chunks = split_audio_if_needed(
            audio_path,
            work_dir,
            max_bytes=10**12,
            chunk_seconds=chunk_seconds,
            max_duration_seconds=float(chunk_seconds),
        )
        total = len(chunks)
        if total > 1:
            chunk_results: list[tuple[float, list[TranscriptSegment]]] = []
            detected_lang: str | None = language
            for idx, chunk in enumerate(chunks, start=1):
                pct = 36 + int(((idx - 1) / total) * 60)
                _emit_progress(
                    progress_callback,
                    pct,
                    f"本地 mlx-whisper 转写中：第 {idx}/{total} 段 ({pct}%)…",
                    idx,
                    total,
                )
                segs, lang = _run_mlx_whisper_single(
                    mlx_whisper,
                    chunk.path,
                    model_name=model_name,
                    language=language,
                )
                if lang and not detected_lang:
                    detected_lang = lang
                chunk_results.append((chunk.offset_seconds, segs))
                done_pct = 36 + int((idx / total) * 60)
                _emit_progress(
                    progress_callback,
                    done_pct,
                    f"本地 mlx-whisper 转写中：已完成 {idx}/{total} 段 ({done_pct}%)…",
                    idx,
                    total,
                )
            return merge_chunk_segments(chunk_results), detected_lang

    _emit_progress(
        progress_callback,
        45,
        f"本地 mlx-whisper ({model_name}) 转写中…",
        1,
        1,
    )
    return _run_mlx_whisper_single(
        mlx_whisper,
        audio_path,
        model_name=model_name,
        language=language,
    )


def _post_cloud_chunk(
    client: httpx.Client,
    endpoint: str,
    api_key: str,
    model: str,
    chunk_path: Path,
    language: str | None,
    fallback_duration: float | None,
) -> tuple[list[TranscriptSegment], str | None]:
    headers: dict[str, str] = {}
    if api_key.strip():
        headers["Authorization"] = f"Bearer {api_key.strip()}"

    mime_type = "audio/mpeg" if chunk_path.suffix.lower() == ".mp3" else "audio/wav"

    # Try verbose_json first; gracefully fall back to json or omitted response_format if unsupported
    format_attempts: list[str | None] = ["verbose_json", "json", None]
    last_error = ""

    for resp_fmt in format_attempts:
        data: dict[str, str] = {"model": model}
        if resp_fmt is not None:
            data["response_format"] = resp_fmt
        if language and language.strip():
            data["language"] = language.strip()

        with chunk_path.open("rb") as f:
            files = {"file": (chunk_path.name, f, mime_type)}
            resp = client.post(endpoint, headers=headers, data=data, files=files)

        if resp.status_code == 200:
            content_type = resp.headers.get("content-type", "").lower()
            if "application/json" in content_type or resp.text.lstrip().startswith("{"):
                return parse_cloud_stt_response(resp.json(), fallback_duration=fallback_duration)
            return parse_cloud_stt_response(resp.text, fallback_duration=fallback_duration)

        last_error = f"HTTP {resp.status_code}: {resp.text[:300]}"
        # Only retry alternate response_format on 400/422 validation errors
        if resp.status_code not in (400, 422):
            raise RuntimeError(f"云端 STT 请求失败 ({last_error})")

    raise RuntimeError(f"云端 STT 请求失败 ({last_error})")


def transcribe_cloud_stt(
    audio_path: Path,
    work_dir: Path,
    cloud_config: CloudSttConfig,
    language: str | None = None,
    max_bytes: int = DEFAULT_MAX_CLOUD_BYTES,
    http_client: httpx.Client | None = None,
    progress_callback: Callable[[int, str], None] | None = None,
    volc_chunk_seconds: int = VOLCENGINE_SAUC_CHUNK_SECONDS,
) -> tuple[list[TranscriptSegment], str | None]:
    """Transcribe audio via Cloud STT (Volcengine Ark SAUC WebSocket or OpenAI-compatible HTTP) with automatic chunking."""
    if not cloud_config.api_key.strip():
        raise RuntimeError("云端 STT 需要填写 API Key，请前往扩展设置完善配置")

    use_volc_sauc = http_client is None and is_volcengine_ark_stt(
        cloud_config.base_url, cloud_config.model
    )

    if use_volc_sauc:
        chunks = split_audio_if_needed(
            audio_path,
            work_dir,
            max_bytes=max_bytes,
            chunk_seconds=volc_chunk_seconds,
            max_duration_seconds=float(volc_chunk_seconds),
        )
        total = len(chunks)
        volc_results: list[tuple[float, list[TranscriptSegment]]] = []
        detected_lang: str | None = language

        for idx, chunk in enumerate(chunks, start=1):
            base_pct = 36 + int(((idx - 1) / max(1, total)) * 60)
            if total > 1:
                _emit_progress(
                    progress_callback,
                    base_pct,
                    f"云端转写中：第 {idx}/{total} 段 ({base_pct}%)…",
                    idx,
                    total,
                )
            else:
                _emit_progress(
                    progress_callback,
                    50,
                    f"正在使用云端 STT ({cloud_config.model}) 转写…",
                    1,
                    1,
                )

            def _make_retry_cb(seg_idx: int, seg_pct: int) -> Callable[[int, int, Exception], None]:
                def _on_retry(attempt: int, max_attempts: int, _exc: Exception) -> None:
                    if total > 1:
                        _emit_progress(
                            progress_callback,
                            seg_pct,
                            f"云端转写中：第 {seg_idx}/{total} 段（第 {attempt + 1}/{max_attempts} 次重试）…",
                            seg_idx,
                            total,
                        )
                    else:
                        _emit_progress(
                            progress_callback,
                            seg_pct,
                            f"云端转写重试中（第 {attempt + 1}/{max_attempts} 次）…",
                            1,
                            1,
                        )

                return _on_retry

            try:
                segs, lang = transcribe_volcengine_sauc_chunk(
                    audio_path=chunk.path,
                    api_key=cloud_config.api_key,
                    base_url=cloud_config.base_url,
                    model=cloud_config.model,
                    language=language,
                    fallback_duration=chunk.duration_seconds,
                    on_retry=_make_retry_cb(idx, base_pct),
                )
            except Exception as exc:
                if total > 1:
                    raise RuntimeError(f"第 {idx}/{total} 段转写失败：{exc}") from exc
                raise

            if lang and not detected_lang:
                detected_lang = lang
            volc_results.append((chunk.offset_seconds, segs))
            if total > 1:
                done_pct = 36 + int((idx / total) * 60)
                _emit_progress(
                    progress_callback,
                    done_pct,
                    f"云端转写中：已完成 {idx}/{total} 段 ({done_pct}%)…",
                    idx,
                    total,
                )

        return merge_chunk_segments(volc_results), detected_lang

    chunks = split_audio_if_needed(audio_path, work_dir, max_bytes=max_bytes)
    endpoint = build_cloud_stt_url(cloud_config.base_url)

    owns_client = http_client is None
    client = http_client or httpx.Client(timeout=httpx.Timeout(180.0, connect=20.0))

    chunk_results: list[tuple[float, list[TranscriptSegment]]] = []
    detected_language: str | None = language
    total = len(chunks)

    try:
        for idx, chunk in enumerate(chunks, start=1):
            pct = 36 + int(((idx - 1) / max(1, total)) * 60)
            if total > 1:
                _emit_progress(
                    progress_callback,
                    pct,
                    f"云端转写中：第 {idx}/{total} 段 ({pct}%)…",
                    idx,
                    total,
                )
            else:
                _emit_progress(
                    progress_callback,
                    50,
                    f"正在使用云端 STT ({cloud_config.model}) 转写…",
                    1,
                    1,
                )
            segs, lang = _post_cloud_chunk(
                client=client,
                endpoint=endpoint,
                api_key=cloud_config.api_key,
                model=cloud_config.model,
                chunk_path=chunk.path,
                language=language,
                fallback_duration=chunk.duration_seconds,
            )
            if lang and not detected_language:
                detected_language = lang
            chunk_results.append((chunk.offset_seconds, segs))
            if total > 1:
                done_pct = 36 + int((idx / total) * 60)
                _emit_progress(
                    progress_callback,
                    done_pct,
                    f"云端转写中：已完成 {idx}/{total} 段 ({done_pct}%)…",
                    idx,
                    total,
                )
    finally:
        if owns_client:
            client.close()

    return merge_chunk_segments(chunk_results), detected_language
