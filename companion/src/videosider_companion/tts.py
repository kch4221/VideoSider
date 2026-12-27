from __future__ import annotations

import base64
import hashlib
import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import httpx

from .models import TtsSynthesizeRequest

VOLCENGINE_PLAN_TTS_UNIDIRECTIONAL_URL = (
    "https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional"
)
VOLCENGINE_DEFAULT_TTS_RESOURCE_ID = "seed-tts-2.0"
VOLCENGINE_DEFAULT_TTS_VOICE = "zh_female_xiaohe_uranus_bigtts"

OPENAI_DEFAULT_TTS_BASE_URL = "https://api.openai.com/v1"
OPENAI_DEFAULT_TTS_MODEL = "tts-1"
OPENAI_DEFAULT_TTS_VOICE = "alloy"

TTS_DEFAULT_TIMEOUT = 30.0
TTS_CACHE_MAX_ENTRIES = 200
TTS_CACHE_MAX_BYTES = 50 * 1024 * 1024  # 50 MB cap


class TtsClientError(RuntimeError):
    """Non-retryable TTS client error (invalid key, bad speaker, empty text, etc.)."""


@dataclass(frozen=True)
class TtsAudioResult:
    audio_bytes: bytes
    media_type: str
    cache_hit: bool = False


def media_type_for_format(audio_format: Literal["mp3", "wav"]) -> str:
    return "audio/wav" if audio_format == "wav" else "audio/mpeg"


def resolve_volcengine_tts_url(base_url: str | None) -> str:
    clean = (base_url or "").strip().rstrip("/")
    if clean.startswith(("http://", "https://")) and "openspeech.bytedance.com" in clean.lower():
        if "/tts/" in clean:
            return clean
    return VOLCENGINE_PLAN_TTS_UNIDIRECTIONAL_URL


def resolve_volcengine_tts_resource_id(model: str | None) -> str:
    m = (model or "").strip()
    lower = m.lower()
    if lower.startswith("seed-tts") or lower.startswith("volc."):
        return m
    return VOLCENGINE_DEFAULT_TTS_RESOURCE_ID


def speed_to_volcengine_speech_rate(speed: float) -> int:
    clamped = max(0.5, min(2.0, float(speed)))
    rate = int(round((clamped - 1.0) * 100))
    return max(-50, min(100, rate))


def build_openai_tts_url(base_url: str | None) -> str:
    clean = (base_url or OPENAI_DEFAULT_TTS_BASE_URL).strip().rstrip("/")
    if not clean:
        clean = OPENAI_DEFAULT_TTS_BASE_URL
    if clean.endswith("/audio/speech"):
        return clean
    if clean.endswith("/v1") or "/api/v" in clean or "/api/plan/v" in clean:
        return f"{clean}/audio/speech"
    return f"{clean}/v1/audio/speech"


def parse_volcengine_ndjson_audio(raw_text: str) -> bytes:
    """Parse Volcengine OpenSpeech TTS v3 unidirectional NDJSON response into raw audio bytes."""
    chunks: list[bytes] = []
    error_code: int | None = None
    error_message: str = ""

    for line in raw_text.splitlines():
        trimmed = line.strip()
        if not trimmed:
            continue
        try:
            obj: dict[str, Any] = json.loads(trimmed)
        except json.JSONDecodeError:
            continue

        code = obj.get("code")
        if isinstance(code, int) and code not in (0, 20000000):
            error_code = code
            error_message = str(obj.get("message") or obj.get("error") or "")

        b64_data = obj.get("data")
        if isinstance(b64_data, str) and b64_data:
            try:
                chunks.append(base64.b64decode(b64_data))
            except Exception as exc:
                raise RuntimeError(f"火山豆包 TTS 返回的音频 Base64 解码失败: {exc}") from exc

    if error_code is not None and not chunks:
        raise TtsClientError(
            f"火山豆包 TTS 合成失败 (code={error_code}): {error_message or '请检查 API Key 与音色 ID'}"
        )

    audio = b"".join(chunks)
    if not audio:
        detail = f" (code={error_code}: {error_message})" if error_code is not None else ""
        raise RuntimeError(f"火山豆包 TTS 未返回音频数据{detail}")
    return audio


class TtsDiskCache:
    """Bounded SHA-256 disk cache for synthesized TTS audio files."""

    def __init__(
        self,
        cache_dir: Path,
        max_entries: int = TTS_CACHE_MAX_ENTRIES,
        max_bytes: int = TTS_CACHE_MAX_BYTES,
    ) -> None:
        self.cache_dir = cache_dir
        self.max_entries = max(1, max_entries)
        self.max_bytes = max(1024, max_bytes)
        self.cache_dir.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def build_key(
        *,
        provider: str,
        model: str,
        voice: str,
        speed: float,
        audio_format: str,
        text: str,
    ) -> str:
        payload = json.dumps(
            {
                "provider": provider.strip().lower(),
                "model": model.strip(),
                "voice": voice.strip(),
                "speed": round(float(speed), 2),
                "format": audio_format.strip().lower(),
                "text": text.strip(),
            },
            ensure_ascii=False,
            sort_keys=True,
        )
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()

    def _entry_path(self, key: str, audio_format: Literal["mp3", "wav"]) -> Path:
        ext = "wav" if audio_format == "wav" else "mp3"
        return self.cache_dir / f"{key}.{ext}"

    def get(self, key: str, audio_format: Literal["mp3", "wav"]) -> bytes | None:
        path = self._entry_path(key, audio_format)
        if not path.is_file():
            return None
        try:
            data = path.read_bytes()
            if not data:
                return None
            # Touch mtime for LRU ordering
            os.utime(path, None)
            return data
        except OSError:
            return None

    def set(self, key: str, audio_format: Literal["mp3", "wav"], audio_bytes: bytes) -> None:
        if not audio_bytes:
            return
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        path = self._entry_path(key, audio_format)
        tmp = path.with_suffix(path.suffix + ".tmp")
        try:
            tmp.write_bytes(audio_bytes)
            tmp.replace(path)
        except OSError:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass
            return
        self._prune()

    def _prune(self) -> None:
        files = [
            p
            for p in self.cache_dir.iterdir()
            if p.is_file() and p.suffix in (".mp3", ".wav")
        ]
        if not files:
            return
        entries: list[tuple[float, int, Path]] = []
        total_bytes = 0
        for p in files:
            try:
                st = p.stat()
                entries.append((st.st_mtime, st.st_size, p))
                total_bytes += st.st_size
            except OSError:
                continue

        # Oldest first
        entries.sort(key=lambda item: item[0])
        count = len(entries)
        for _mtime, size, path in entries:
            if count <= self.max_entries and total_bytes <= self.max_bytes:
                break
            try:
                path.unlink(missing_ok=True)
                count -= 1
                total_bytes -= size
            except OSError:
                continue


def synthesize_volcengine_tts(
    *,
    text: str,
    api_key: str,
    base_url: str | None = None,
    model: str | None = None,
    voice: str | None = None,
    speed: float = 1.0,
    audio_format: Literal["mp3", "wav"] = "mp3",
    timeout: float = TTS_DEFAULT_TIMEOUT,
) -> bytes:
    clean_key = (api_key or "").strip()
    if not clean_key:
        raise TtsClientError("火山豆包 TTS 需要填写 API Key")

    url = resolve_volcengine_tts_url(base_url)
    resource_id = resolve_volcengine_tts_resource_id(model)
    speaker = (voice or "").strip() or VOLCENGINE_DEFAULT_TTS_VOICE
    speech_rate = speed_to_volcengine_speech_rate(speed)

    payload = {
        "user": {"uid": "videosider"},
        "req_params": {
            "text": text.strip(),
            "speaker": speaker,
            "audio_params": {
                "format": audio_format,
                "sample_rate": 24000,
                "speech_rate": speech_rate,
            },
        },
    }
    headers = {
        "Content-Type": "application/json",
        "X-Api-Key": clean_key,
        "X-Api-Resource-Id": resource_id,
    }

    try:
        resp = httpx.post(url, json=payload, headers=headers, timeout=timeout)
    except httpx.TimeoutException as exc:
        raise RuntimeError("火山豆包 TTS 请求超时，请稍后重试") from exc
    except httpx.HTTPError as exc:
        raise RuntimeError(f"火山豆包 TTS 网络错误: {exc}") from exc

    if resp.status_code in (400, 401, 403, 404):
        detail = resp.text.strip()[:260]
        raise TtsClientError(
            f"火山豆包 TTS 认证或参数错误 (HTTP {resp.status_code}): {detail or resp.reason_phrase}"
        )
    if resp.status_code >= 400:
        detail = resp.text.strip()[:260]
        raise RuntimeError(
            f"火山豆包 TTS 服务异常 (HTTP {resp.status_code}): {detail or resp.reason_phrase}"
        )

    return parse_volcengine_ndjson_audio(resp.text)


def synthesize_openai_tts(
    *,
    text: str,
    api_key: str,
    base_url: str | None = None,
    model: str | None = None,
    voice: str | None = None,
    speed: float = 1.0,
    audio_format: Literal["mp3", "wav"] = "mp3",
    timeout: float = TTS_DEFAULT_TIMEOUT,
) -> bytes:
    clean_key = (api_key or "").strip()
    if not clean_key:
        raise TtsClientError("OpenAI 兼容 TTS 需要填写 API Key")

    url = build_openai_tts_url(base_url)
    clamped_speed = max(0.25, min(4.0, float(speed)))
    payload = {
        "model": (model or "").strip() or OPENAI_DEFAULT_TTS_MODEL,
        "input": text.strip(),
        "voice": (voice or "").strip() or OPENAI_DEFAULT_TTS_VOICE,
        "response_format": audio_format,
        "speed": clamped_speed,
    }
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {clean_key}",
    }

    try:
        resp = httpx.post(url, json=payload, headers=headers, timeout=timeout)
    except httpx.TimeoutException as exc:
        raise RuntimeError("OpenAI TTS 请求超时，请稍后重试") from exc
    except httpx.HTTPError as exc:
        raise RuntimeError(f"OpenAI TTS 网络错误: {exc}") from exc

    if resp.status_code in (400, 401, 403, 404):
        detail = resp.text.strip()[:260]
        raise TtsClientError(
            f"OpenAI TTS 认证或参数错误 (HTTP {resp.status_code}): {detail or resp.reason_phrase}"
        )
    if resp.status_code >= 400:
        detail = resp.text.strip()[:260]
        raise RuntimeError(
            f"OpenAI TTS 服务异常 (HTTP {resp.status_code}): {detail or resp.reason_phrase}"
        )

    if not resp.content:
        raise RuntimeError("OpenAI TTS 未返回音频内容")
    return resp.content


def synthesize_tts(req: TtsSynthesizeRequest) -> tuple[bytes, str]:
    clean_text = (req.text or "").strip()
    if not clean_text:
        raise TtsClientError("TTS 文本不能为空")
    if len(clean_text) > 600:
        raise TtsClientError("单次 TTS 文本过长（最多 600 字）")

    audio_format: Literal["mp3", "wav"] = "wav" if req.format == "wav" else "mp3"
    media_type = media_type_for_format(audio_format)

    if req.provider == "openai":
        audio = synthesize_openai_tts(
            text=clean_text,
            api_key=req.api_key,
            base_url=req.base_url,
            model=req.model,
            voice=req.voice,
            speed=req.speed,
            audio_format=audio_format,
        )
        return audio, media_type

    audio = synthesize_volcengine_tts(
        text=clean_text,
        api_key=req.api_key,
        base_url=req.base_url,
        model=req.model,
        voice=req.voice,
        speed=req.speed,
        audio_format=audio_format,
    )
    return audio, media_type


def synthesize_tts_with_cache(
    req: TtsSynthesizeRequest,
    cache: TtsDiskCache,
    synthesizer=synthesize_tts,
) -> TtsAudioResult:
    clean_text = (req.text or "").strip()
    if not clean_text:
        raise TtsClientError("TTS 文本不能为空")
    if len(clean_text) > 600:
        raise TtsClientError("单次 TTS 文本过长（最多 600 字）")

    audio_format: Literal["mp3", "wav"] = "wav" if req.format == "wav" else "mp3"
    media_type = media_type_for_format(audio_format)

    if req.provider == "openai":
        eff_model = (req.model or "").strip() or OPENAI_DEFAULT_TTS_MODEL
        eff_voice = (req.voice or "").strip() or OPENAI_DEFAULT_TTS_VOICE
    else:
        eff_model = resolve_volcengine_tts_resource_id(req.model)
        eff_voice = (req.voice or "").strip() or VOLCENGINE_DEFAULT_TTS_VOICE

    cache_key = cache.build_key(
        provider=req.provider,
        model=eff_model,
        voice=eff_voice,
        speed=req.speed,
        audio_format=audio_format,
        text=clean_text,
    )
    cached = cache.get(cache_key, audio_format)
    if cached is not None:
        return TtsAudioResult(audio_bytes=cached, media_type=media_type, cache_hit=True)

    audio_bytes, out_media_type = synthesizer(req)
    cache.set(cache_key, audio_format, audio_bytes)
    return TtsAudioResult(audio_bytes=audio_bytes, media_type=out_media_type, cache_hit=False)
