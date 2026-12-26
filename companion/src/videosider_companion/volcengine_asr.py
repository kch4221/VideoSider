from __future__ import annotations

import asyncio
import gzip
import json
import struct
import subprocess
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .models import TranscriptSegment

VOLCENGINE_PLAN_SAUC_NOSTREAM_URL = (
    "wss://openspeech.bytedance.com/api/v3/plan/sauc/bigmodel_nostream"
)
VOLCENGINE_DEFAULT_RESOURCE_ID = "volc.seedasr.sauc.duration"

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
        "wav",
        "-",
    ]
    proc = subprocess.run(cmd, capture_output=True, check=False)
    if proc.returncode != 0 or not proc.stdout:
        err = proc.stderr.decode("utf-8", "replace")[-300:]
        raise RuntimeError(f"ffmpeg 转换 16kHz WAV 失败: {err}")
    return proc.stdout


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


async def _transcribe_wav_via_sauc_async(
    wav_bytes: bytes,
    api_key: str,
    ws_url: str,
    resource_id: str,
    language: str | None = None,
    fallback_duration: float | None = None,
) -> tuple[list[TranscriptSegment], str | None]:
    try:
        import websockets  # type: ignore
    except ImportError as exc:
        raise RuntimeError("缺少 websockets 依赖，请在 companion 目录运行 uv sync") from exc

    req_id = str(uuid.uuid4())
    headers = {
        "X-Api-Key": api_key.strip(),
        "X-Api-Resource-Id": resource_id,
        "X-Api-Request-Id": req_id,
        "X-Api-Connect-Id": req_id,
        "X-Api-Sequence": "-1",
    }

    # 200ms chunk at 16kHz mono 16-bit PCM = 6400 bytes; send in 32KB (~1s) slices for fast batch throughput
    chunk_bytes = 32000
    slices = [wav_bytes[i : i + chunk_bytes] for i in range(0, len(wav_bytes), chunk_bytes)]
    if not slices:
        return [], language

    last_payload: dict[str, Any] | None = None

    async with websockets.connect(
        ws_url,
        additional_headers=headers,
        max_size=16 * 1024 * 1024,
        open_timeout=20,
        close_timeout=10,
    ) as ws:
        seq = 1
        await ws.send(build_full_client_request(seq, language=language))
        seq += 1

        # Wait for initial handshake ack
        ack_raw = await asyncio.wait_for(ws.recv(), timeout=20)
        if isinstance(ack_raw, (bytes, bytearray)):
            ack = parse_sauc_response(bytes(ack_raw))
            if ack.code != 0:
                raise RuntimeError(
                    f"火山方舟语音识别握手失败 (code={ack.code}): {ack.payload_msg}"
                )

        async def sender() -> None:
            nonlocal seq
            for idx, piece in enumerate(slices):
                is_last = idx == len(slices) - 1
                await ws.send(build_audio_only_request(seq, piece, is_last=is_last))
                if not is_last:
                    seq += 1
                    await asyncio.sleep(0.01)

        send_task = asyncio.create_task(sender())
        try:
            async for raw_msg in ws:
                if not isinstance(raw_msg, (bytes, bytearray)):
                    continue
                parsed = parse_sauc_response(bytes(raw_msg))
                if parsed.code != 0:
                    raise RuntimeError(
                        f"火山方舟语音识别错误 (code={parsed.code}): {parsed.payload_msg}"
                    )
                if parsed.payload_msg:
                    last_payload = parsed.payload_msg
                if parsed.is_last_package:
                    break
        finally:
            if not send_task.done():
                send_task.cancel()
            try:
                await send_task
            except asyncio.CancelledError:
                pass

    segments = extract_segments_from_sauc_payload(last_payload, fallback_duration=fallback_duration)
    return segments, language


def transcribe_volcengine_sauc_chunk(
    audio_path: Path,
    api_key: str,
    base_url: str,
    model: str,
    language: str | None = None,
    fallback_duration: float | None = None,
) -> tuple[list[TranscriptSegment], str | None]:
    wav_bytes = convert_audio_to_16k_wav_bytes(audio_path)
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
        )
    )
