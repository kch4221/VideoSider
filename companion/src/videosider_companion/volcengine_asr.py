from __future__ import annotations

import asyncio
import gzip
import json
import random
import struct
import subprocess
import threading
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from .audio import JobCancelledError
from .models import TranscriptSegment

VOLCENGINE_PLAN_SAUC_NOSTREAM_URL = (
    "wss://openspeech.bytedance.com/api/v3/plan/sauc/bigmodel_nostream"
)
VOLCENGINE_DEFAULT_RESOURCE_ID = "volc.seedasr.sauc.duration"

# Split long audio into 60s segments for Volcengine SAUC bigmodel_nostream so each
# WebSocket session stays small (~1.9MB WAV), finishes quickly (~5-8s), reports
# granular progress, and never hits server per-session duration/size limits.
VOLCENGINE_SAUC_CHUNK_SECONDS = 60
VOLCENGINE_SAUC_OPEN_TIMEOUT = 20.0
VOLCENGINE_SAUC_ACK_TIMEOUT = 20.0
VOLCENGINE_SAUC_RECV_TIMEOUT = 90.0
VOLCENGINE_SAUC_CHUNK_TIMEOUT = 180.0
VOLCENGINE_SAUC_MAX_RETRIES = 3
VOLCENGINE_SAUC_RETRY_BASE_DELAY = 1.0

PROTOCOL_VERSION_V1 = 0b0001
MSG_CLIENT_FULL_REQUEST = 0b0001
MSG_CLIENT_AUDIO_ONLY = 0b0010
MSG_SERVER_FULL_RESPONSE = 0b1001
MSG_SERVER_ERROR_RESPONSE = 0b1111

FLAG_POS_SEQUENCE = 0b0001
FLAG_NEG_WITH_SEQUENCE = 0b0011

SERIALIZATION_NONE = 0b0000
SERIALIZATION_JSON = 0b0001

COMPRESSION_GZIP = 0b0001


class SaucClientError(RuntimeError):
    """Non-retryable Volcengine SAUC error (e.g., invalid credentials or parameters)."""


class SaucTransientError(RuntimeError):
    """Retryable Volcengine SAUC error (e.g., network drop, timeout, server busy)."""


def compute_retry_backoff(attempt: int, base_delay: float) -> float:
    """Computes exponential retry backoff with gentle multiplicative jitter."""
    if base_delay <= 0:
        return 0.0
    factor = 1 << max(0, min(5, attempt - 1))
    capped = min(10.0, base_delay * factor)
    return capped * random.uniform(0.75, 1.25)


async def _cancellable_async_sleep(delay: float, cancel_event: threading.Event | None) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise JobCancelledError("任务已取消")
    if delay <= 0:
        return
    remaining = delay
    while remaining > 0:
        if cancel_event is not None and cancel_event.is_set():
            raise JobCancelledError("任务已取消")
        step = min(0.05, remaining)
        await asyncio.sleep(step)
        remaining -= step
    if cancel_event is not None and cancel_event.is_set():
        raise JobCancelledError("任务已取消")


@dataclass
class SaucResponse:
    code: int = 0
    event: int = 0
    is_last_package: bool = False
    payload_sequence: int = 0
    payload_msg: dict[str, Any] | None = None


def is_volcengine_ark_stt(base_url: str, model: str) -> bool:
    u = (base_url or "").lower()
    m = (model or "").lower()
    return (
        "ark." in u and "volces.com" in u
        or "openspeech.bytedance.com" in u
        or "doubao-seed-asr" in m
        or "volc.seedasr" in m
    )


def resolve_volcengine_sauc_url(base_url: str) -> str:
    clean = (base_url or "").strip().rstrip("/")
    if clean.startswith("wss://") or clean.startswith("ws://"):
        return clean
    return VOLCENGINE_PLAN_SAUC_NOSTREAM_URL


def resolve_volcengine_resource_id(model: str) -> str:
    m = (model or "").strip()
    if m.startswith("volc."):
        return m
    return VOLCENGINE_DEFAULT_RESOURCE_ID


def build_sauc_header(
    message_type: int,
    flags: int,
    serialization: int = SERIALIZATION_JSON,
    compression: int = COMPRESSION_GZIP,
) -> bytes:
    return bytes(
        [
            (PROTOCOL_VERSION_V1 << 4) | 1,
            (message_type << 4) | flags,
            (serialization << 4) | compression,
            0x00,
        ]
    )


def build_full_client_request(seq: int, language: str | None = None) -> bytes:
    req_obj: dict[str, Any] = {
        "model_name": "bigmodel",
        "enable_itn": True,
        "enable_punc": True,
        "enable_ddc": True,
        "show_utterances": True,
    }
    if language and language.strip():
        req_obj["language"] = language.strip()

    payload = {
        "user": {"uid": "videosider"},
        "audio": {
            "format": "wav",
            "codec": "raw",
            "rate": 16000,
            "bits": 16,
            "channel": 1,
        },
        "request": req_obj,
    }
    compressed = gzip.compress(json.dumps(payload).encode("utf-8"))
    header = build_sauc_header(MSG_CLIENT_FULL_REQUEST, FLAG_POS_SEQUENCE)
    return header + struct.pack(">i", seq) + struct.pack(">I", len(compressed)) + compressed


def build_audio_only_request(seq: int, chunk: bytes, is_last: bool = False) -> bytes:
    flags = FLAG_NEG_WITH_SEQUENCE if is_last else FLAG_POS_SEQUENCE
    wire_seq = -seq if is_last else seq
    compressed = gzip.compress(chunk)
    header = build_sauc_header(
        MSG_CLIENT_AUDIO_ONLY,
        flags,
        serialization=SERIALIZATION_NONE,
        compression=COMPRESSION_GZIP,
    )
    return header + struct.pack(">i", wire_seq) + struct.pack(">I", len(compressed)) + compressed


def parse_sauc_response(msg: bytes) -> SaucResponse:
    if len(msg) < 4:
        return SaucResponse(code=-1)

    resp = SaucResponse()
    header_size = msg[0] & 0x0F
    message_type = msg[1] >> 4
    flags = msg[1] & 0x0F
    serialization = msg[2] >> 4
    compression = msg[2] & 0x0F

    payload = msg[header_size * 4 :]

    if flags & 0x01:
        resp.payload_sequence = struct.unpack(">i", payload[:4])[0]
        payload = payload[4:]
    if flags & 0x02:
        resp.is_last_package = True
    if flags & 0x04:
        resp.event = struct.unpack(">i", payload[:4])[0]
        payload = payload[4:]

    if message_type == MSG_SERVER_FULL_RESPONSE:
        payload_size = struct.unpack(">I", payload[:4])[0]
        payload = payload[4 : 4 + payload_size]
    elif message_type == MSG_SERVER_ERROR_RESPONSE:
        resp.code = struct.unpack(">i", payload[:4])[0]
        payload_size = struct.unpack(">I", payload[4:8])[0]
        payload = payload[8 : 8 + payload_size]

    if not payload:
        return resp

    if compression == COMPRESSION_GZIP:
        payload = gzip.decompress(payload)

    if serialization == SERIALIZATION_JSON:
        resp.payload_msg = json.loads(payload.decode("utf-8"))

    return resp


def _wrap_pcm_as_16k_wav(pcm_bytes: bytes) -> bytes:
    """Wrap 16kHz 16-bit mono PCM bytes with a valid 44-byte RIFF/WAVE header."""
    data_len = len(pcm_bytes)
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + data_len,
        b"WAVE",
        b"fmt ",
        16,
        1,
        1,
        16000,
        32000,
        2,
        16,
        b"data",
        data_len,
    )
    return header + pcm_bytes


def convert_audio_to_16k_wav_bytes(audio_path: Path) -> bytes:
    raw = audio_path.read_bytes()
    if len(raw) >= 44 and raw[:4] == b"RIFF" and raw[8:12] == b"WAVE":
        sample_rate = struct.unpack("<I", raw[24:28])[0]
        channels = struct.unpack("<H", raw[22:24])[0]
        bits = struct.unpack("<H", raw[34:36])[0]
        if sample_rate == 16000 and channels == 1 and bits == 16:
            return raw

    cmd = [
        "ffmpeg",
        "-v",
        "quiet",
        "-y",
        "-i",
        str(audio_path),
        "-acodec",
        "pcm_s16le",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "s16le",
        "-",
    ]
    proc = subprocess.run(cmd, capture_output=True, check=False)
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", "replace")[-300:]
        raise RuntimeError(f"ffmpeg 转换 16kHz WAV 失败: {err}")
    if not proc.stdout:
        return _wrap_pcm_as_16k_wav(b"")
    return _wrap_pcm_as_16k_wav(proc.stdout)


def extract_segments_from_sauc_payload(
    payload_msg: dict[str, Any] | None,
    fallback_duration: float | None = None,
) -> list[TranscriptSegment]:
    if not isinstance(payload_msg, dict):
        return []
    result = payload_msg.get("result")
    if not isinstance(result, dict):
        return []

    utterances = result.get("utterances")
    segments: list[TranscriptSegment] = []
    if isinstance(utterances, list) and utterances:
        for utt in utterances:
            if not isinstance(utt, dict):
                continue
            text = str(utt.get("text", "")).strip()
            if not text:
                continue
            start = max(0.0, round(float(utt.get("start_time", 0)) / 1000.0, 2))
            end = max(start, round(float(utt.get("end_time", start * 1000.0)) / 1000.0, 2))
            segments.append(TranscriptSegment(start=start, end=end, text=text))
        if segments:
            return segments

    text = result.get("text")
    if isinstance(text, str) and text.strip():
        dur = fallback_duration or 5.0
        audio_info = payload_msg.get("audio_info")
        if isinstance(audio_info, dict) and isinstance(audio_info.get("duration"), (int, float)):
            dur = round(float(audio_info["duration"]) / 1000.0, 2)
        return [TranscriptSegment(start=0.0, end=max(0.0, dur), text=text.strip())]

    return []


def _classify_sauc_server_error(
    code: int,
    payload_msg: dict[str, Any] | None,
    stage: str = "识别",
) -> RuntimeError:
    if code >= 50000000:
        return SaucTransientError(
            f"火山方舟语音识别{stage}服务暂时不可用 (code={code}): {payload_msg}"
        )
    return SaucClientError(
        f"火山方舟语音识别{stage}失败 (code={code}): {payload_msg}"
    )


def _extract_ws_http_status(exc: BaseException) -> int | None:
    response = getattr(exc, "response", None)
    if response is not None and isinstance(getattr(response, "status_code", None), int):
        return int(response.status_code)
    status_code = getattr(exc, "status_code", None)
    if isinstance(status_code, int):
        return status_code
    return None


async def _transcribe_wav_via_sauc_once(
    wav_bytes: bytes,
    api_key: str,
    ws_url: str,
    resource_id: str,
    language: str | None = None,
    fallback_duration: float | None = None,
    open_timeout: float = VOLCENGINE_SAUC_OPEN_TIMEOUT,
    ack_timeout: float = VOLCENGINE_SAUC_ACK_TIMEOUT,
    recv_timeout: float = VOLCENGINE_SAUC_RECV_TIMEOUT,
    chunk_timeout: float = VOLCENGINE_SAUC_CHUNK_TIMEOUT,
    slice_delay: float = 0.01,
    cancel_event: threading.Event | None = None,
) -> tuple[list[TranscriptSegment], str | None]:
    try:
        import websockets  # type: ignore
        from websockets.exceptions import ConnectionClosedOK  # type: ignore
    except ImportError as exc:
        raise RuntimeError("缺少 websockets 依赖，请在 companion 目录运行 uv sync") from exc

    if cancel_event is not None and cancel_event.is_set():
        raise JobCancelledError("任务已取消")

    # Skip empty WAV (header-only or empty payload)
    if len(wav_bytes) <= 44:
        return [], language

    req_id = str(uuid.uuid4())
    headers = {
        "X-Api-Key": api_key.strip(),
        "X-Api-Resource-Id": resource_id,
        "X-Api-Request-Id": req_id,
        "X-Api-Connect-Id": req_id,
        "X-Api-Sequence": "-1",
    }

    # 32KB (~1s of 16kHz 16-bit mono PCM) per frame balances upload throughput and responsiveness
    chunk_bytes = 32000
    slices = [wav_bytes[i : i + chunk_bytes] for i in range(0, len(wav_bytes), chunk_bytes)]
    if not slices:
        return [], language

    async def _run_session() -> dict[str, Any] | None:
        # Disable client-side WebSocket keepalive pings (ping_interval=None, ping_timeout=None):
        # Volcengine OpenSpeech bigmodel_nostream pauses Pong responses while decoding buffered
        # audio, which causes websockets' default 20s/20s ping timer to abort with 1011.
        # Application-level open/ack/recv/chunk timeouts guard against hung connections instead.
        async with websockets.connect(
            ws_url,
            additional_headers=headers,
            max_size=16 * 1024 * 1024,
            open_timeout=open_timeout,
            close_timeout=10,
            ping_interval=None,
            ping_timeout=None,
        ) as ws:
            seq = 1
            await ws.send(build_full_client_request(seq, language=language))
            seq += 1

            ack_raw = await asyncio.wait_for(ws.recv(), timeout=ack_timeout)
            if isinstance(ack_raw, (bytes, bytearray)):
                ack = parse_sauc_response(bytes(ack_raw))
                if ack.code != 0:
                    raise _classify_sauc_server_error(ack.code, ack.payload_msg, stage="握手")

            async def sender() -> None:
                nonlocal seq
                for idx, piece in enumerate(slices):
                    is_last = idx == len(slices) - 1
                    await ws.send(build_audio_only_request(seq, piece, is_last=is_last))
                    if not is_last:
                        seq += 1
                        if slice_delay > 0:
                            await asyncio.sleep(slice_delay)

            async def receiver() -> dict[str, Any] | None:
                last_payload: dict[str, Any] | None = None
                received_last = False
                while True:
                    try:
                        raw_msg = await asyncio.wait_for(ws.recv(), timeout=recv_timeout)
                    except ConnectionClosedOK:
                        break
                    if not isinstance(raw_msg, (bytes, bytearray)):
                        continue
                    parsed = parse_sauc_response(bytes(raw_msg))
                    if parsed.code != 0:
                        raise _classify_sauc_server_error(parsed.code, parsed.payload_msg)
                    if parsed.payload_msg:
                        last_payload = parsed.payload_msg
                    if parsed.is_last_package:
                        received_last = True
                        break

                if not received_last:
                    raise SaucTransientError(
                        "火山方舟 WebSocket 连接提前关闭，未收到完整识别结果"
                    )
                return last_payload

            send_task = asyncio.create_task(sender())
            recv_task = asyncio.create_task(receiver())
            cancel_task: asyncio.Task[None] | None = None

            async def _watch_cancel() -> None:
                assert cancel_event is not None
                while not cancel_event.is_set():
                    await asyncio.sleep(0.05)
                raise JobCancelledError("任务已取消")

            if cancel_event is not None:
                cancel_task = asyncio.create_task(_watch_cancel())

            tasks: set[asyncio.Task[Any]] = {send_task, recv_task}
            if cancel_task is not None:
                tasks.add(cancel_task)

            try:
                done, _ = await asyncio.wait(
                    tasks,
                    return_when=asyncio.FIRST_EXCEPTION,
                )
                if cancel_task is not None and cancel_task in done:
                    for t in (send_task, recv_task):
                        if not t.done():
                            t.cancel()
                    return cancel_task.result()  # type: ignore[return-value]

                if recv_task in done:
                    if not send_task.done():
                        send_task.cancel()
                    if cancel_task is not None and not cancel_task.done():
                        cancel_task.cancel()
                    try:
                        await send_task
                    except (asyncio.CancelledError, Exception):
                        pass
                    return recv_task.result()

                send_exc = send_task.exception() if not send_task.cancelled() else None
                if send_exc is not None:
                    recv_task.cancel()
                    if cancel_task is not None and not cancel_task.done():
                        cancel_task.cancel()
                    try:
                        await recv_task
                    except (asyncio.CancelledError, Exception):
                        pass
                    raise send_exc

                return await recv_task
            finally:
                for task in tasks:
                    if not task.done():
                        task.cancel()
                for task in tasks:
                    try:
                        await task
                    except (asyncio.CancelledError, Exception):
                        pass

    last_payload = await asyncio.wait_for(_run_session(), timeout=chunk_timeout)
    segments = extract_segments_from_sauc_payload(last_payload, fallback_duration=fallback_duration)
    return segments, language


async def _transcribe_wav_via_sauc_async(
    wav_bytes: bytes,
    api_key: str,
    ws_url: str,
    resource_id: str,
    language: str | None = None,
    fallback_duration: float | None = None,
    max_retries: int = VOLCENGINE_SAUC_MAX_RETRIES,
    retry_base_delay: float = VOLCENGINE_SAUC_RETRY_BASE_DELAY,
    on_retry: Callable[[int, int, Exception], None] | None = None,
    open_timeout: float = VOLCENGINE_SAUC_OPEN_TIMEOUT,
    ack_timeout: float = VOLCENGINE_SAUC_ACK_TIMEOUT,
    recv_timeout: float = VOLCENGINE_SAUC_RECV_TIMEOUT,
    chunk_timeout: float = VOLCENGINE_SAUC_CHUNK_TIMEOUT,
    slice_delay: float = 0.01,
    cancel_event: threading.Event | None = None,
) -> tuple[list[TranscriptSegment], str | None]:
    try:
        from websockets.exceptions import WebSocketException  # type: ignore
    except ImportError as exc:
        raise RuntimeError("缺少 websockets 依赖，请在 companion 目录运行 uv sync") from exc

    attempts = max(1, max_retries)
    last_error: Exception | None = None

    for attempt in range(1, attempts + 1):
        if cancel_event is not None and cancel_event.is_set():
            raise JobCancelledError("任务已取消")
        try:
            return await _transcribe_wav_via_sauc_once(
                wav_bytes=wav_bytes,
                api_key=api_key,
                ws_url=ws_url,
                resource_id=resource_id,
                language=language,
                fallback_duration=fallback_duration,
                open_timeout=open_timeout,
                ack_timeout=ack_timeout,
                recv_timeout=recv_timeout,
                chunk_timeout=chunk_timeout,
                slice_delay=slice_delay,
                cancel_event=cancel_event,
            )
        except (JobCancelledError, SaucClientError):
            raise
        except (SaucTransientError, TimeoutError, asyncio.TimeoutError, OSError, WebSocketException) as exc:
            http_status = _extract_ws_http_status(exc)
            if http_status in (400, 401, 403, 404):
                raise SaucClientError(
                    f"火山方舟语音识别认证或请求失败 (HTTP {http_status})，请检查 API Key 与模型配置"
                ) from exc

            last_error = exc
            if attempt >= attempts:
                break
            if on_retry is not None:
                on_retry(attempt, attempts, exc)
            delay = compute_retry_backoff(attempt, retry_base_delay)
            await _cancellable_async_sleep(delay, cancel_event)

    detail = str(last_error) if last_error else "未知连接错误"
    if isinstance(last_error, (TimeoutError, asyncio.TimeoutError)) and not detail:
        detail = "等待服务响应超时"
    raise RuntimeError(f"火山方舟语音识别失败（已尝试 {attempts} 次）：{detail}") from last_error


def transcribe_volcengine_sauc_chunk(
    audio_path: Path,
    api_key: str,
    base_url: str,
    model: str,
    language: str | None = None,
    fallback_duration: float | None = None,
    max_retries: int = VOLCENGINE_SAUC_MAX_RETRIES,
    retry_base_delay: float = VOLCENGINE_SAUC_RETRY_BASE_DELAY,
    on_retry: Callable[[int, int, Exception], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> tuple[list[TranscriptSegment], str | None]:
    if cancel_event is not None and cancel_event.is_set():
        raise JobCancelledError("任务已取消")
    wav_bytes = convert_audio_to_16k_wav_bytes(audio_path)
    if cancel_event is not None and cancel_event.is_set():
        raise JobCancelledError("任务已取消")
    ws_url = resolve_volcengine_sauc_url(base_url)
    resource_id = resolve_volcengine_resource_id(model)
    return asyncio.run(
        _transcribe_wav_via_sauc_async(
            wav_bytes=wav_bytes,
            api_key=api_key,
            ws_url=ws_url,
            resource_id=resource_id,
            language=language,
            fallback_duration=fallback_duration,
            max_retries=max_retries,
            retry_base_delay=retry_base_delay,
            on_retry=on_retry,
            cancel_event=cancel_event,
        )
    )
