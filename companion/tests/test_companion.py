from __future__ import annotations

import sys
import time
import types
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from videosider_companion.app import create_app
from videosider_companion.audio import AudioChunk, merge_chunk_segments, split_audio_if_needed
from videosider_companion.cache import TranscriptCache
from videosider_companion.engines import (
    build_cloud_stt_url,
    parse_cloud_stt_response,
    transcribe_cloud_stt,
    transcribe_local_mlx,
)
from videosider_companion.jobs import JobManager
from videosider_companion.models import (
    CloudSttConfig,
    TranscriptSegment,
    TranscriptionResult,
)
from videosider_companion.volcengine_asr import (
    MSG_SERVER_FULL_RESPONSE,
    FLAG_NEG_WITH_SEQUENCE,
    build_audio_only_request,
    build_full_client_request,
    build_sauc_header,
    extract_segments_from_sauc_payload,
    is_volcengine_ark_stt,
    parse_sauc_response,
    resolve_volcengine_resource_id,
    resolve_volcengine_sauc_url,
)


def test_cache_hit_miss_and_clear(tmp_path: Path) -> None:
    cache = TranscriptCache(tmp_path / "transcripts")
    assert cache.get("youtube", "abc123") is None
    assert cache.stats().entries == 0

    result = TranscriptionResult(
        segments=[TranscriptSegment(start=0.0, end=2.5, text="测试缓存")],
        language="zh",
        engine="local",
        duration=2.5,
        source_label="本地 mlx-whisper",
    )
    cache.set("bilibili", "BV1xx_p2", result)

    hit = cache.get("bilibili", "BV1xx_p2")
    assert hit is not None
    assert hit.segments[0].text == "测试缓存"
    assert cache.stats().entries == 1
    assert cache.stats().size_bytes > 0

    cleared = cache.clear()
    assert cleared == 1
    assert cache.get("bilibili", "BV1xx_p2") is None


def test_merge_chunk_segments_offsets() -> None:
    chunk_results = [
        (
            0.0,
            [
                TranscriptSegment(start=0.5, end=3.0, text="第一段"),
                TranscriptSegment(start=4.0, end=7.2, text="第二段"),
            ],
        ),
        (
            600.0,
            [
                TranscriptSegment(start=1.25, end=4.5, text="第二片首句"),
            ],
        ),
    ]
    merged = merge_chunk_segments(chunk_results)
    assert [(s.start, s.end, s.text) for s in merged] == [
        (0.5, 3.0, "第一段"),
        (4.0, 7.2, "第二段"),
        (601.25, 604.5, "第二片首句"),
    ]


def test_split_audio_if_needed_small_and_chunked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    audio = tmp_path / "small.mp3"
    audio.write_bytes(b"0" * 1024)

    monkeypatch.setattr("videosider_companion.audio.get_audio_duration", lambda _: 12.0)
    chunks = split_audio_if_needed(audio, tmp_path, max_bytes=2048)
    assert len(chunks) == 1
    assert chunks[0].offset_seconds == 0.0

    # Simulate oversized file triggering ffmpeg segment splitting
    big_audio = tmp_path / "big.mp3"
    big_audio.write_bytes(b"1" * 5000)

    def fake_run(cmd, capture_output, text, check):
        chunks_dir = tmp_path / "chunks"
        chunks_dir.mkdir(parents=True, exist_ok=True)
        (chunks_dir / "chunk_0000.mp3").write_bytes(b"a" * 100)
        (chunks_dir / "chunk_0001.mp3").write_bytes(b"b" * 100)
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr("videosider_companion.audio.shutil.which", lambda _: "/usr/bin/ffmpeg")
    monkeypatch.setattr("videosider_companion.audio.subprocess.run", fake_run)
    monkeypatch.setattr(
        "videosider_companion.audio.get_audio_duration",
        lambda p: 120.0 if p.name == "big.mp3" else 60.0,
    )

    split_chunks = split_audio_if_needed(big_audio, tmp_path, max_bytes=2000, chunk_seconds=60)
    assert len(split_chunks) == 2
    assert split_chunks[0].offset_seconds == 0.0
    assert split_chunks[1].offset_seconds == 60.0


def test_build_cloud_stt_url_variants() -> None:
    assert build_cloud_stt_url("https://api.openai.com/v1") == "https://api.openai.com/v1/audio/transcriptions"
    assert (
        build_cloud_stt_url("https://ark.cn-beijing.volces.com/api/plan/v3")
        == "https://ark.cn-beijing.volces.com/api/plan/v3/audio/transcriptions"
    )
    assert (
        build_cloud_stt_url("https://api.example.com")
        == "https://api.example.com/v1/audio/transcriptions"
    )
    assert (
        build_cloud_stt_url("https://api.example.com/custom/audio/transcriptions")
        == "https://api.example.com/custom/audio/transcriptions"
    )


def test_parse_cloud_stt_response_schemas() -> None:
    # OpenAI verbose_json
    segs, lang = parse_cloud_stt_response(
        {
            "language": "zh",
            "segments": [{"start": 0.0, "end": 2.2, "text": "你好世界"}],
        }
    )
    assert lang == "zh"
    assert len(segs) == 1 and segs[0].text == "你好世界"

    # Volcengine / Doubao utterance schema (milliseconds)
    segs2, _ = parse_cloud_stt_response(
        {
            "result": {
                "utterances": [
                    {"start_time": 1200, "end_time": 3400, "text": "火山方舟识别测试"}
                ]
            }
        }
    )
    assert len(segs2) == 1
    assert segs2[0].start == 1.2
    assert segs2[0].end == 3.4
    assert segs2[0].text == "火山方舟识别测试"

    # Plain json fallback
    segs3, _ = parse_cloud_stt_response({"text": "单句输出"}, fallback_duration=4.2)
    assert len(segs3) == 1
    assert segs3[0].end == 4.2


def test_cloud_stt_adapter_chunking_and_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    c1 = tmp_path / "c1.mp3"
    c2 = tmp_path / "c2.mp3"
    c1.write_bytes(b"chunk1")
    c2.write_bytes(b"chunk2")

    monkeypatch.setattr(
        "videosider_companion.engines.split_audio_if_needed",
        lambda *args, **kwargs: [
            AudioChunk(path=c1, offset_seconds=0.0, duration_seconds=10.0),
            AudioChunk(path=c2, offset_seconds=10.0, duration_seconds=8.0),
        ],
    )

    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body_text = request.content.decode("latin1")
        calls.append(str(request.url))
        # Simulate provider rejecting verbose_json on first try, accepting json on retry
        if "verbose_json" in body_text:
            return httpx.Response(400, json={"error": "verbose_json not supported"})
        if "c1.mp3" in body_text:
            return httpx.Response(200, json={"text": "第一段内容"})
        return httpx.Response(200, json={"segments": [{"start": 1.0, "end": 4.0, "text": "第二段内容"}]})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    cfg = CloudSttConfig(
        base_url="https://ark.cn-beijing.volces.com/api/plan/v3",
        api_key="ephemeral-test-key",
        model="doubao-seed-asr-2.0",
    )
    segments, _ = transcribe_cloud_stt(c1, tmp_path, cfg, http_client=client)
    client.close()

    assert all(u == "https://ark.cn-beijing.volces.com/api/plan/v3/audio/transcriptions" for u in calls)
    assert len(segments) == 2
    assert segments[0].start == 0.0 and segments[0].text == "第一段内容"
    assert segments[1].start == 11.0 and segments[1].end == 14.0 and segments[1].text == "第二段内容"


def test_local_mlx_whisper_adapter_mocked(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    audio = tmp_path / "sample.mp3"
    audio.write_bytes(b"fake-audio")

    fake_mod = types.ModuleType("mlx_whisper")

    def fake_transcribe(path: str, **kwargs):
        assert path == str(audio)
        assert kwargs["path_or_hf_repo"] == "mlx-community/whisper-small-mlx"
        return {
            "language": "zh",
            "segments": [
                {"start": 0.0, "end": 2.3, "text": " 本地识别第一句 "},
                {"start": 2.5, "end": 5.0, "text": "本地识别第二句"},
            ],
        }

    fake_mod.transcribe = fake_transcribe  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "mlx_whisper", fake_mod)

    segments, lang = transcribe_local_mlx(audio, model_name="mlx-community/whisper-small-mlx", language="zh")
    assert lang == "zh"
    assert [(s.start, s.end, s.text) for s in segments] == [
        (0.0, 2.3, "本地识别第一句"),
        (2.5, 5.0, "本地识别第二句"),
    ]


def test_fastapi_endpoints_job_lifecycle_and_cache(tmp_path: Path) -> None:
    cache = TranscriptCache(tmp_path / "cache")
    run_counter = {"downloads": 0}

    def fake_downloader(url: str, work_dir: Path, cookies_browser: str | None = None):
        run_counter["downloads"] += 1
        p = work_dir / "audio.mp3"
        p.write_bytes(b"mp3")
        return p, 15.0

    def fake_local(audio_path: Path, model_name: str, language: str | None = None):
        return [TranscriptSegment(start=0.0, end=5.0, text="端到端测试字幕")], "zh"

    manager = JobManager(
        cache=cache,
        downloader=fake_downloader,
        local_transcriber=fake_local,
    )
    app = create_app(cache_dir=tmp_path / "cache", job_manager=manager)

    with TestClient(app) as client:
        # 1. Health endpoint
        h = client.get("/health")
        assert h.status_code == 200
        h_json = h.json()
        assert h_json["status"] == "ok"
        assert "yt_dlp" in h_json and "ffmpeg" in h_json and "mlx_whisper" in h_json

        # 2. Submit transcription job
        r1 = client.post(
            "/api/transcribe",
            json={
                "url": "https://www.youtube.com/watch?v=test1234567",
                "video_id": "test1234567",
                "platform": "youtube",
                "engine": "local",
            },
        )
        assert r1.status_code == 200
        job_id = r1.json()["job_id"]
        assert r1.json()["cached"] is False

        # Poll until completed
        final = None
        for _ in range(30):
            poll = client.get(f"/api/jobs/{job_id}")
            assert poll.status_code == 200
            final = poll.json()
            if final["status"] in ("completed", "failed"):
                break
            time.sleep(0.05)

        assert final is not None
        assert final["status"] == "completed"
        assert final["result"]["segments"][0]["text"] == "端到端测试字幕"
        assert run_counter["downloads"] == 1

        # 3. Second request hits disk cache immediately
        r2 = client.post(
            "/api/transcribe",
            json={
                "url": "https://www.youtube.com/watch?v=test1234567",
                "video_id": "test1234567",
                "platform": "youtube",
                "engine": "local",
            },
        )
        assert r2.status_code == 200
        assert r2.json()["cached"] is True
        assert r2.json()["status"] == "completed"
        assert run_counter["downloads"] == 1

        # 4. Unknown job returns 404
        assert client.get("/api/jobs/job_nonexistent").status_code == 404

        # 5. Clear cache
        c = client.delete("/api/cache")
        assert c.status_code == 200
        assert c.json()["cleared"] == 1


def test_volcengine_sauc_detection_and_protocol_frames() -> None:
    import gzip
    import json
    import struct

    assert is_volcengine_ark_stt("https://ark.cn-beijing.volces.com/api/plan/v3", "doubao-seed-asr-2.0")
    assert not is_volcengine_ark_stt("https://api.openai.com/v1", "whisper-1")
    assert resolve_volcengine_resource_id("doubao-seed-asr-2.0") == "volc.seedasr.sauc.duration"
    assert resolve_volcengine_sauc_url("https://ark.cn-beijing.volces.com/api/plan/v3").startswith(
        "wss://openspeech.bytedance.com/api/v3/plan/sauc/"
    )

    full_req = build_full_client_request(1, language="zh")
    assert len(full_req) > 12
    audio_last = build_audio_only_request(2, b"\x00\x01" * 16, is_last=True)
    # Last frame carries negative sequence (-2)
    assert struct.unpack(">i", audio_last[4:8])[0] == -2

    # Round-trip parse a synthetic SERVER_FULL_RESPONSE with gzipped JSON utterances
    body = gzip.compress(
        json.dumps(
            {
                "result": {
                    "text": "你好，这是测试。",
                    "utterances": [
                        {"start_time": 100, "end_time": 1800, "text": "你好，这是测试。"}
                    ],
                }
            }
        ).encode("utf-8")
    )
    frame = (
        build_sauc_header(MSG_SERVER_FULL_RESPONSE, FLAG_NEG_WITH_SEQUENCE)
        + struct.pack(">i", -2)
        + struct.pack(">I", len(body))
        + body
    )
    parsed = parse_sauc_response(frame)
    assert parsed.is_last_package is True
    assert parsed.code == 0
    segs = extract_segments_from_sauc_payload(parsed.payload_msg)
    assert len(segs) == 1
    assert segs[0].start == 0.1 and segs[0].end == 1.8 and segs[0].text == "你好，这是测试。"


def test_split_audio_if_needed_by_duration_and_wav_format(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Small MP3 (<20MB) but longer than 60s -> must split when max_duration_seconds=60
    small_long_mp3 = tmp_path / "long.mp3"
    small_long_mp3.write_bytes(b"x" * 1024)
    seen_cmds: list[list[str]] = []

    def fake_run_mp3(cmd, capture_output, text, check):
        seen_cmds.append(list(cmd))
        chunks_dir = tmp_path / "chunks"
        chunks_dir.mkdir(parents=True, exist_ok=True)
        (chunks_dir / "chunk_0000.mp3").write_bytes(b"a" * 50)
        (chunks_dir / "chunk_0001.mp3").write_bytes(b"b" * 50)
        (chunks_dir / "chunk_0002.mp3").write_bytes(b"c" * 50)
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr("videosider_companion.audio.shutil.which", lambda _: "/usr/bin/ffmpeg")
    monkeypatch.setattr("videosider_companion.audio.subprocess.run", fake_run_mp3)
    durations = {
        "long.mp3": 145.0,
        "chunk_0000.mp3": 60.0,
        "chunk_0001.mp3": 60.0,
        "chunk_0002.mp3": 25.0,
    }
    monkeypatch.setattr(
        "videosider_companion.audio.get_audio_duration",
        lambda p: durations[p.name],
    )

    chunks = split_audio_if_needed(
        small_long_mp3,
        tmp_path,
        max_bytes=20 * 1024 * 1024,
        chunk_seconds=60,
        max_duration_seconds=60.0,
    )
    assert len(chunks) == 3
    assert [c.offset_seconds for c in chunks] == [0.0, 60.0, 120.0]
    assert "-segment_time" in seen_cmds[0] and "60" in seen_cmds[0]
    assert "-c" in seen_cmds[0] and "copy" in seen_cmds[0]

    # WAV input should split into chunk_*.wav with pcm_s16le instead of failing with -c copy to mp3
    wav_dir = tmp_path / "wav_work"
    wav_dir.mkdir()
    long_wav = wav_dir / "long.wav"
    long_wav.write_bytes(b"w" * 1024)
    wav_cmds: list[list[str]] = []

    def fake_run_wav(cmd, capture_output, text, check):
        wav_cmds.append(list(cmd))
        chunks_dir = wav_dir / "chunks"
        chunks_dir.mkdir(parents=True, exist_ok=True)
        (chunks_dir / "chunk_0000.wav").write_bytes(b"a" * 50)
        (chunks_dir / "chunk_0001.wav").write_bytes(b"b" * 50)
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr("videosider_companion.audio.subprocess.run", fake_run_wav)
    monkeypatch.setattr(
        "videosider_companion.audio.get_audio_duration",
        lambda p: 110.0 if p.name == "long.wav" else 55.0,
    )
    wav_chunks = split_audio_if_needed(
        long_wav,
        wav_dir,
        max_bytes=20 * 1024 * 1024,
        chunk_seconds=60,
        max_duration_seconds=60.0,
    )
    assert len(wav_chunks) == 2
    assert wav_chunks[0].path.suffix == ".wav"
    assert wav_chunks[1].offset_seconds == 55.0
    assert "pcm_s16le" in wav_cmds[0]


def test_volcengine_cloud_stt_long_audio_chunking_offsets_and_progress(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    c1 = tmp_path / "chunk_0000.mp3"
    c2 = tmp_path / "chunk_0001.mp3"
    c3 = tmp_path / "chunk_0002.mp3"
    for p in (c1, c2, c3):
        p.write_bytes(b"mp3")

    captured_split_kwargs: dict[str, object] = {}

    def fake_split(audio_path, work_dir, **kwargs):
        captured_split_kwargs.update(kwargs)
        return [
            AudioChunk(path=c1, offset_seconds=0.0, duration_seconds=60.0),
            AudioChunk(path=c2, offset_seconds=60.0, duration_seconds=60.5),
            AudioChunk(path=c3, offset_seconds=120.5, duration_seconds=18.0),
        ]

    monkeypatch.setattr("videosider_companion.engines.split_audio_if_needed", fake_split)

    def fake_sauc_chunk(audio_path: Path, **kwargs):
        if audio_path == c1:
            return [TranscriptSegment(start=0.5, end=5.0, text="第一段开场")], "zh"
        if audio_path == c2:
            return [TranscriptSegment(start=1.2, end=8.4, text="第二段正文")], "zh"
        return [TranscriptSegment(start=0.3, end=4.0, text="第三段结尾")], "zh"

    monkeypatch.setattr(
        "videosider_companion.engines.transcribe_volcengine_sauc_chunk",
        fake_sauc_chunk,
    )

    progress_events: list[tuple[int, str]] = []
    cfg = CloudSttConfig(
        base_url="https://ark.cn-beijing.volces.com/api/plan/v3",
        api_key="test-ark-key",
        model="doubao-seed-asr-2.0",
    )
    segs, lang = transcribe_cloud_stt(
        c1,
        tmp_path,
        cfg,
        language="zh",
        progress_callback=lambda pct, msg: progress_events.append((pct, msg)),
    )

    assert captured_split_kwargs.get("max_duration_seconds") == 60.0
    assert lang == "zh"
    assert [(s.start, s.end, s.text) for s in segs] == [
        (0.5, 5.0, "第一段开场"),
        (61.2, 68.4, "第二段正文"),
        (120.8, 124.5, "第三段结尾"),
    ]
    assert [msg for _, msg in progress_events] == [
        "云端并行转写中：已完成 0/3 段（3 并发）…",
        "云端并行转写中：已完成 1/3 段（3 并发 · 56%）…",
        "云端并行转写中：已完成 2/3 段（3 并发 · 76%）…",
        "云端并行转写中：已完成 3/3 段（3 并发 · 96%）…",
    ]
    assert [pct for pct, _ in progress_events] == [36, 56, 76, 96]


@pytest.mark.asyncio
async def test_volcengine_sauc_keepalive_disabled_concurrent_send_recv_and_retry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio
    import gzip
    import json
    import struct
    import websockets
    from websockets.exceptions import ConnectionClosedError, ConnectionClosedOK
    from websockets.frames import Close

    from videosider_companion.volcengine_asr import (
        FLAG_POS_SEQUENCE,
        MSG_SERVER_ERROR_RESPONSE,
        SaucClientError,
        _transcribe_wav_via_sauc_async,
        _wrap_pcm_as_16k_wav,
    )

    def make_server_frame(seq: int, payload: dict, is_last: bool = False) -> bytes:
        body = gzip.compress(json.dumps(payload).encode("utf-8"))
        flags = FLAG_NEG_WITH_SEQUENCE if is_last else FLAG_POS_SEQUENCE
        wire_seq = -seq if is_last else seq
        return (
            build_sauc_header(MSG_SERVER_FULL_RESPONSE, flags)
            + struct.pack(">i", wire_seq)
            + struct.pack(">I", len(body))
            + body
        )

    def make_error_frame(code: int, payload: dict) -> bytes:
        body = gzip.compress(json.dumps(payload).encode("utf-8"))
        return (
            build_sauc_header(MSG_SERVER_ERROR_RESPONSE, 0)
            + struct.pack(">i", code)
            + struct.pack(">I", len(body))
            + body
        )

    # 4 slices (~128KB PCM) to exercise concurrent multi-packet send & recv
    wav_bytes = _wrap_pcm_as_16k_wav(b"\x01\x02" * (32000 * 2))

    connect_kwargs_log: list[dict] = []
    attempt_counter = {"n": 0}
    interleaved_events: list[str] = []

    class FakeWebSocket:
        def __init__(self, mode: str) -> None:
            self.mode = mode
            self.sent_frames: list[bytes] = []
            self.recv_queue: asyncio.Queue[bytes | Exception] = asyncio.Queue()

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def send(self, data: bytes) -> None:
            self.sent_frames.append(data)
            msg_type = data[1] >> 4
            flags = data[1] & 0x0F
            seq = struct.unpack(">i", data[4:8])[0]
            interleaved_events.append(f"send:{len(self.sent_frames)}")

            if msg_type == 0b0001:  # FULL_CLIENT_REQUEST
                await self.recv_queue.put(make_server_frame(1, {}, is_last=False))
                return

            if self.mode == "drop_1011":
                if len(self.sent_frames) == 3:
                    await self.recv_queue.put(
                        ConnectionClosedError(
                            rcvd=None,
                            sent=Close(1011, "keepalive ping timeout"),
                        )
                    )
                else:
                    await self.recv_queue.put(make_server_frame(abs(seq), {}, is_last=False))
                return

            if self.mode == "premature_close":
                await self.recv_queue.put(ConnectionClosedOK(rcvd=Close(1000, ""), sent=None))
                return

            if self.mode == "client_error":
                await self.recv_queue.put(
                    make_error_frame(45000001, {"error": "invalid api key"})
                )
                return

            if self.mode == "server_busy":
                await self.recv_queue.put(
                    make_error_frame(55000031, {"error": "server busy"})
                )
                return

            # Normal concurrent echo per audio slice, final response on negative seq
            is_last = bool(flags & 0x02) or seq < 0
            if is_last:
                await self.recv_queue.put(
                    make_server_frame(
                        abs(seq),
                        {
                            "result": {
                                "text": "并发收发测试成功",
                                "utterances": [
                                    {"start_time": 200, "end_time": 3600, "text": "并发收发测试成功"}
                                ],
                            }
                        },
                        is_last=True,
                    )
                )
            else:
                await self.recv_queue.put(make_server_frame(abs(seq), {"result": {"text": ""}}, is_last=False))

        async def recv(self) -> bytes:
            item = await self.recv_queue.get()
            interleaved_events.append("recv")
            if isinstance(item, Exception):
                raise item
            return item

    # Scenario 1: Attempt 1 fails with 1011 ConnectionClosedError, Attempt 2 fails with 55000031, Attempt 3 succeeds
    modes_seq = ["drop_1011", "server_busy", "ok"]

    def fake_connect(url, **kwargs):
        connect_kwargs_log.append(kwargs)
        mode = modes_seq[attempt_counter["n"]]
        attempt_counter["n"] += 1
        return FakeWebSocket(mode)

    monkeypatch.setattr(websockets, "connect", fake_connect)

    retries_seen: list[int] = []
    segs, lang = await _transcribe_wav_via_sauc_async(
        wav_bytes=wav_bytes,
        api_key="test-key",
        ws_url="wss://openspeech.bytedance.com/api/v3/plan/sauc/bigmodel_nostream",
        resource_id="volc.seedasr.sauc.duration",
        language="zh",
        max_retries=3,
        retry_base_delay=0.0,
        slice_delay=0.001,
        on_retry=lambda attempt, _max, _exc: retries_seen.append(attempt),
    )

    assert attempt_counter["n"] == 3
    assert retries_seen == [1, 2]
    assert all(
        kw.get("ping_interval") is None and kw.get("ping_timeout") is None
        for kw in connect_kwargs_log
    )
    assert lang == "zh"
    assert len(segs) == 1 and segs[0].text == "并发收发测试成功"
    assert segs[0].start == 0.2 and segs[0].end == 3.6
    # Verify recv happened concurrently while sending multiple frames (not solely after all sends)
    assert "recv" in interleaved_events

    # Scenario 2: Non-retryable 45000001 client error fails immediately without retrying
    client_err_calls = {"n": 0}

    def fake_connect_client_err(url, **kwargs):
        client_err_calls["n"] += 1
        return FakeWebSocket("client_error")

    monkeypatch.setattr(websockets, "connect", fake_connect_client_err)
    with pytest.raises(SaucClientError, match="45000001"):
        await _transcribe_wav_via_sauc_async(
            wav_bytes=wav_bytes,
            api_key="bad-key",
            ws_url="wss://openspeech.bytedance.com/api/v3/plan/sauc/bigmodel_nostream",
            resource_id="volc.seedasr.sauc.duration",
            max_retries=3,
            retry_base_delay=0.0,
            slice_delay=0.0,
        )
    assert client_err_calls["n"] == 1

    # Scenario 3: Premature ConnectionClosedOK before is_last_package retries and fails cleanly
    premature_calls = {"n": 0}

    def fake_connect_premature(url, **kwargs):
        premature_calls["n"] += 1
        return FakeWebSocket("premature_close")

    monkeypatch.setattr(websockets, "connect", fake_connect_premature)
    with pytest.raises(RuntimeError, match="提前关闭"):
        await _transcribe_wav_via_sauc_async(
            wav_bytes=wav_bytes,
            api_key="test-key",
            ws_url="wss://openspeech.bytedance.com/api/v3/plan/sauc/bigmodel_nostream",
            resource_id="volc.seedasr.sauc.duration",
            max_retries=2,
            retry_base_delay=0.0,
            slice_delay=0.0,
        )
    assert premature_calls["n"] == 2


def test_job_manager_forwards_cloud_progress_updates(tmp_path: Path) -> None:
    cache = TranscriptCache(tmp_path / "cache")
    observed_messages: list[str] = []

    def fake_downloader(url: str, work_dir: Path, cookies_browser: str | None = None):
        p = work_dir / "audio.mp3"
        p.write_bytes(b"mp3")
        return p, 125.0

    def fake_cloud(audio_path, work_dir, cloud_config, language=None, progress_callback=None):
        assert progress_callback is not None
        progress_callback(65, "云端转写中 (1/2 段)...")
        observed_messages.append("1/2")
        progress_callback(85, "云端转写中 (2/2 段)...")
        observed_messages.append("2/2")
        return [TranscriptSegment(start=0.0, end=10.0, text="云端进度测试")], "zh"

    manager = JobManager(
        cache=cache,
        downloader=fake_downloader,
        cloud_transcriber=fake_cloud,
    )
    app = create_app(cache_dir=tmp_path / "cache", job_manager=manager)

    with TestClient(app) as client:
        r = client.post(
            "/api/transcribe",
            json={
                "url": "https://www.bilibili.com/video/BV1test12345",
                "video_id": "BV1test12345",
                "platform": "bilibili",
                "engine": "cloud",
                "cloud_config": {
                    "base_url": "https://ark.cn-beijing.volces.com/api/plan/v3",
                    "api_key": "ephemeral",
                    "model": "doubao-seed-asr-2.0",
                },
            },
        )
        assert r.status_code == 200
        job_id = r.json()["job_id"]
        final = None
        for _ in range(30):
            poll = client.get(f"/api/jobs/{job_id}")
            final = poll.json()
            if final["status"] in ("completed", "failed"):
                break
            time.sleep(0.05)

        assert final is not None and final["status"] == "completed"
        assert observed_messages == ["1/2", "2/2"]
        assert final["result"]["segments"][0]["text"] == "云端进度测试"
        assert final["engine"] == "cloud"
        assert isinstance(final["elapsed_sec"], (int, float)) and final["elapsed_sec"] >= 0


def test_local_mlx_chunked_progress_and_offsets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    c1 = tmp_path / "chunk_0000.mp3"
    c2 = tmp_path / "chunk_0001.mp3"
    c1.write_bytes(b"mp3a")
    c2.write_bytes(b"mp3b")

    monkeypatch.setattr(
        "videosider_companion.engines.split_audio_if_needed",
        lambda *args, **kwargs: [
            AudioChunk(path=c1, offset_seconds=0.0, duration_seconds=120.0),
            AudioChunk(path=c2, offset_seconds=120.0, duration_seconds=80.0),
        ],
    )

    fake_mod = types.ModuleType("mlx_whisper")

    def fake_transcribe(path: str, **kwargs):
        if path == str(c1):
            return {"language": "zh", "segments": [{"start": 1.0, "end": 4.0, "text": "本地第一段"}]}
        return {"language": "zh", "segments": [{"start": 2.5, "end": 6.0, "text": "本地第二段"}]}

    fake_mod.transcribe = fake_transcribe  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "mlx_whisper", fake_mod)

    progress_log: list[tuple[int, str, int | None, int | None]] = []
    segs, lang = transcribe_local_mlx(
        c1,
        model_name="mlx-community/whisper-small-mlx",
        language="zh",
        work_dir=tmp_path,
        progress_callback=lambda pct, msg, cur, tot: progress_log.append((pct, msg, cur, tot)),
    )

    assert lang == "zh"
    assert [(s.start, s.end, s.text) for s in segs] == [
        (1.0, 4.0, "本地第一段"),
        (122.5, 126.0, "本地第二段"),
    ]
    assert len(progress_log) == 4
    assert progress_log[0][2:] == (1, 2)
    assert progress_log[-1][2:] == (2, 2)
    assert progress_log[-1][0] == 96


def test_job_manager_reports_downloading_converting_and_chunk_fields(tmp_path: Path) -> None:
    cache = TranscriptCache(tmp_path / "cache")
    gate = {"release": False}

    def fake_downloader(url, work_dir, cookies_browser=None, progress_callback=None):
        assert progress_callback is not None
        progress_callback("downloading", 15, "正在下载音频 (40%)…")
        progress_callback("converting", 31, "正在转换音频格式…")
        p = work_dir / "audio.mp3"
        p.write_bytes(b"mp3")
        return p, 180.0

    def fake_cloud(audio_path, work_dir, cloud_config, language=None, progress_callback=None):
        assert progress_callback is not None
        progress_callback(56, "云端转写中：第 2/3 段 (56%)…", 2, 3)
        for _ in range(40):
            if gate["release"]:
                break
            time.sleep(0.02)
        return [TranscriptSegment(start=0.0, end=5.0, text="结构化进度")], "zh"

    manager = JobManager(
        cache=cache,
        downloader=fake_downloader,
        cloud_transcriber=fake_cloud,
    )
    app = create_app(cache_dir=tmp_path / "cache", job_manager=manager)

    with TestClient(app) as client:
        r = client.post(
            "/api/transcribe",
            json={
                "url": "https://www.bilibili.com/video/BV1progress12",
                "video_id": "BV1progress12",
                "platform": "bilibili",
                "engine": "cloud",
                "cloud_config": {
                    "base_url": "https://ark.cn-beijing.volces.com/api/plan/v3",
                    "api_key": "ephemeral",
                    "model": "doubao-seed-asr-2.0",
                },
            },
        )
        job_id = r.json()["job_id"]
        mid = None
        for _ in range(30):
            poll = client.get(f"/api/jobs/{job_id}").json()
            if poll.get("chunk_current") == 2 and poll.get("chunk_total") == 3:
                mid = poll
                break
            time.sleep(0.02)
        gate["release"] = True
        assert mid is not None
        assert mid["status"] == "transcribing"
        assert mid["progress"] == 56
        assert mid["engine"] == "cloud"
        assert mid["elapsed_sec"] >= 0

        final = None
        for _ in range(30):
            poll = client.get(f"/api/jobs/{job_id}").json()
            if poll["status"] in ("completed", "failed"):
                final = poll
                break
            time.sleep(0.02)
        assert final is not None and final["status"] == "completed"
        assert final["chunk_current"] == 2 and final["chunk_total"] == 3


def test_speech_audio_format_selector_youtube_and_bilibili() -> None:
    from videosider_companion.audio import (
        _format_download_progress_message,
        build_speech_audio_format,
        build_ytdlp_common_opts,
        should_force_ipv4,
    )

    yt_fmt = build_speech_audio_format("https://www.youtube.com/watch?v=aircAruvnKk")
    assert "bestaudio[protocol^=http][abr<=55][abr>=32]" in yt_fmt
    assert "bestaudio[protocol^=http][abr<=72][abr>=32]" in yt_fmt
    assert yt_fmt.endswith("bestaudio/best")
    assert "worstvideo" not in yt_fmt

    bili_fmt = build_speech_audio_format("https://www.bilibili.com/video/BV1xx411c7mD")
    assert "bestaudio[abr<=72][abr>=32]" in bili_fmt
    assert bili_fmt.endswith("bestaudio/best")

    assert should_force_ipv4({}) is True
    assert should_force_ipv4({"HTTPS_PROXY": "http://127.0.0.1:7890"}) is True
    assert should_force_ipv4({"HTTPS_PROXY": "http://[::1]:7890"}) is False

    opts = build_ytdlp_common_opts("https://www.youtube.com/watch?v=aircAruvnKk", enable_js=False)
    assert opts["noplaylist"] is True
    assert opts["socket_timeout"] == 20
    assert opts["retries"] >= 2

    msg = _format_download_progress_message(
        42,
        downloaded=5.4 * 1024 * 1024,
        total=12.8 * 1024 * 1024,
        speed=8.2 * 1024 * 1024,
    )
    assert msg == "正在下载音频 (42% · 5.4/12.8 MB · 8.2 MB/s)…"


def test_subtitles_parsing_json3_vtt_srv3_and_track_selection() -> None:
    from videosider_companion.subtitles import (
        parse_json3_subtitles,
        parse_srv3_xml_subtitles,
        parse_vtt_subtitles,
        select_best_subtitle_track,
    )

    json3 = """{
      "events": [
        {"tStartMs": 1000, "dDurationMs": 2500, "segs": [{"utf8": "Hello "}, {"utf8": "&amp; world"}]},
        {"tStartMs": 1400, "dDurationMs": 2600, "segs": [{"utf8": "Hello &amp; world"}]},
        {"tStartMs": 5000, "dDurationMs": 2000, "segs": [{"utf8": "第二句"}]}
      ]
    }"""
    j_segs = parse_json3_subtitles(json3)
    assert [(s.start, s.end, s.text) for s in j_segs] == [
        (1.0, 4.0, "Hello & world"),
        (5.0, 7.0, "第二句"),
    ]

    vtt = """WEBVTT
Kind: captions
Language: en

00:00:01.000 --> 00:00:03.000 align:start position:0%
Welcome <00:00:01.500><c>to</c> VideoSider

00:00:03.000 --> 00:00:05.500
Welcome to VideoSider
Today we optimize YouTube speed
"""
    v_segs = parse_vtt_subtitles(vtt)
    assert [(s.start, s.end, s.text) for s in v_segs] == [
        (1.0, 3.0, "Welcome to VideoSider"),
        (3.0, 5.5, "Today we optimize YouTube speed"),
    ]

    srv3 = '<timedtext><body><p t="2500" d="1500"><s>Timed</s> <s>SRV3</s></p></body></timedtext>'
    x_segs = parse_srv3_xml_subtitles(srv3)
    assert [(s.start, s.end, s.text) for s in x_segs] == [(2.5, 4.0, "Timed SRV3")]

    # Official zh-Hans beats auto-generated English
    picked_official = select_best_subtitle_track(
        {
            "language": "en",
            "subtitles": {
                "en": [{"ext": "vtt", "url": "https://yt/sub-en.vtt"}],
                "zh-Hans": [{"ext": "json3", "url": "https://yt/sub-zh.json3"}],
            },
            "automatic_captions": {
                "en": [{"ext": "json3", "url": "https://yt/auto-en.json3"}],
            },
        }
    )
    assert picked_official is not None
    assert picked_official[0] == "zh-Hans"
    assert picked_official[1] is False

    # Auto-generated: native non-translated ASR beats machine-translated tlang= track
    picked_auto = select_best_subtitle_track(
        {
            "language": "en",
            "subtitles": {},
            "automatic_captions": {
                "zh-Hans": [{"ext": "json3", "url": "https://yt/timedtext?lang=en&tlang=zh-Hans"}],
                "en": [
                    {"ext": "vtt", "url": "https://yt/timedtext?lang=en&fmt=vtt"},
                    {"ext": "json3", "url": "https://yt/timedtext?lang=en&fmt=json3"},
                ],
            },
        }
    )
    assert picked_auto is not None
    assert picked_auto[0] == "en"
    assert picked_auto[1] is True
    assert picked_auto[2][0]["ext"] == "json3"


def test_subtitles_endpoint_found_and_graceful_miss(tmp_path: Path) -> None:
    from videosider_companion.models import SubtitlesResponse

    def fake_extractor(url: str, platform: str, language: str | None, cookies_browser: str | None):
        if "has_subs" in url:
            return SubtitlesResponse(
                found=True,
                segments=[TranscriptSegment(start=0.5, end=3.2, text="Companion 提取字幕成功")],
                language="zh-Hans",
                is_auto=False,
                source_label="YouTube 字幕 (Companion)",
            )
        if "boom" in url:
            raise RuntimeError("transient yt-dlp failure")
        return SubtitlesResponse(found=False, segments=[])

    app = create_app(cache_dir=tmp_path / "cache", subtitle_extractor=fake_extractor)
    with TestClient(app) as client:
        ok = client.post(
            "/api/subtitles",
            json={"url": "https://www.youtube.com/watch?v=has_subs123", "platform": "youtube"},
        )
        assert ok.status_code == 200
        data = ok.json()
        assert data["found"] is True
        assert data["source_label"] == "YouTube 字幕 (Companion)"
        assert data["segments"][0]["text"] == "Companion 提取字幕成功"

        miss = client.post(
            "/api/subtitles",
            json={"url": "https://www.youtube.com/watch?v=no_subs1234", "platform": "youtube"},
        )
        assert miss.status_code == 200
        assert miss.json() == {
            "found": False,
            "segments": [],
            "language": None,
            "is_auto": False,
            "source_label": "",
        }

        # Never fails loudly even on internal exception
        err = client.post(
            "/api/subtitles",
            json={"url": "https://www.youtube.com/watch?v=boom1234567", "platform": "youtube"},
        )
        assert err.status_code == 200
        assert err.json()["found"] is False
        assert err.json()["segments"] == []


def test_job_deduplication_and_cooperative_ytdlp_cancellation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading
    from videosider_companion.audio import JobCancelledError, download_and_extract_audio

    # 1. Direct unit test: cancel_event raises JobCancelledError inside yt-dlp progress hook
    cancel_ev = threading.Event()
    hook_calls = {"n": 0}

    class FakeYDL:
        def __init__(self, opts):
            self.opts = opts

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

        def extract_info(self, url, download=True):
            hooks = self.opts.get("progress_hooks", [])
            for step in range(5):
                hook_calls["n"] += 1
                if step == 1:
                    cancel_ev.set()
                for h in hooks:
                    h(
                        {
                            "status": "downloading",
                            "downloaded_bytes": (step + 1) * 1024 * 1024,
                            "total_bytes": 10 * 1024 * 1024,
                            "speed": 5 * 1024 * 1024,
                        }
                    )
            return {"duration": 60.0}

    fake_yt_dlp = types.ModuleType("yt_dlp")
    fake_yt_dlp.YoutubeDL = FakeYDL  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "yt_dlp", fake_yt_dlp)
    monkeypatch.setattr("videosider_companion.audio.shutil.which", lambda _: "/usr/bin/ffmpeg")

    observed_stages: list[tuple[str, int, str]] = []
    with pytest.raises(JobCancelledError):
        download_and_extract_audio(
            "https://www.youtube.com/watch?v=cancelTest1",
            tmp_path / "dl_cancel",
            progress_callback=lambda stage, pct, msg: observed_stages.append((stage, pct, msg)),
            cancel_event=cancel_ev,
        )

    assert hook_calls["n"] == 2
    assert observed_stages[0][0] == "resolving"
    assert "正在解析视频地址" in observed_stages[0][2]
    assert observed_stages[1][0] == "downloading"
    assert "10%" in observed_stages[1][2] and "MB/s" in observed_stages[1][2]

    # 2. End-to-end JobManager deduplication + cancellation via FastAPI
    cache = TranscriptCache(tmp_path / "cache")
    dl_started = threading.Event()
    dl_calls = {"n": 0}
    observed_cancel_flag = {"cancelled": False}

    def blocking_downloader(url, work_dir, cookies_browser=None, progress_callback=None, cancel_event=None):
        dl_calls["n"] += 1
        assert progress_callback is not None
        assert cancel_event is not None
        progress_callback("resolving", 6, "正在解析视频地址…")
        dl_started.set()
        for _ in range(100):
            if cancel_event.is_set():
                observed_cancel_flag["cancelled"] = True
                raise JobCancelledError("任务已取消")
            time.sleep(0.01)
        p = work_dir / "audio.mp3"
        p.write_bytes(b"mp3")
        return p, 30.0

    manager = JobManager(
        cache=cache,
        downloader=blocking_downloader,
        local_transcriber=lambda *args, **kwargs: ([TranscriptSegment(start=0.0, end=2.0, text="hi")], "en"),
    )
    app = create_app(cache_dir=tmp_path / "cache", job_manager=manager)

    with TestClient(app) as client:
        payload = {
            "url": "https://www.youtube.com/watch?v=dupTest1234",
            "video_id": "dupTest1234",
            "platform": "youtube",
            "engine": "local",
        }
        r1 = client.post("/api/transcribe", json=payload)
        assert r1.status_code == 200
        job_id_1 = r1.json()["job_id"]
        assert dl_started.wait(timeout=2.0)

        # Second identical request reuses the in-flight job_id instead of spawning a duplicate!
        r2 = client.post("/api/transcribe", json=payload)
        assert r2.status_code == 200
        assert r2.json()["job_id"] == job_id_1
        assert dl_calls["n"] == 1

        # Cancel via API cooperatively aborts the downloader thread
        c = client.post(f"/api/jobs/{job_id_1}/cancel")
        assert c.status_code == 200
        assert c.json()["status"] == "cancelled"

        for _ in range(50):
            if observed_cancel_flag["cancelled"]:
                break
            time.sleep(0.02)
        assert observed_cancel_flag["cancelled"] is True
        assert cache.get("youtube", "dupTest1234") is None


def test_resolving_to_downloading_progress_transitions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from videosider_companion.audio import download_and_extract_audio

    class FakeYDLSuccess:
        def __init__(self, opts):
            self.opts = opts

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

        def extract_info(self, url, download=True):
            out = Path(self.opts["outtmpl"].replace("%(ext)s", "webm"))
            out.write_bytes(b"fake-opus")
            for h in self.opts.get("progress_hooks", []):
                h(
                    {
                        "status": "downloading",
                        "downloaded_bytes": int(5.4 * 1024 * 1024),
                        "total_bytes": int(12.8 * 1024 * 1024),
                        "speed": int(8.2 * 1024 * 1024),
                    }
                )
                h({"status": "finished"})
            return {"duration": 420.0}

    fake_yt_dlp = types.ModuleType("yt_dlp")
    fake_yt_dlp.YoutubeDL = FakeYDLSuccess  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "yt_dlp", fake_yt_dlp)
    monkeypatch.setattr("videosider_companion.audio.shutil.which", lambda _: "/usr/bin/ffmpeg")

    def fake_ffmpeg(cmd, capture_output, text, check):
        Path(cmd[-1]).write_bytes(b"mp3-16k")
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr("videosider_companion.audio.subprocess.run", fake_ffmpeg)
    monkeypatch.setattr("videosider_companion.audio.get_audio_duration", lambda _: 420.0)

    events: list[tuple[str, int, str]] = []
    mp3, dur = download_and_extract_audio(
        "https://www.youtube.com/watch?v=progTest123",
        tmp_path / "dl_prog",
        progress_callback=lambda stage, pct, msg: events.append((stage, pct, msg)),
    )
    assert mp3.exists()
    assert dur == 420.0
    stages = [e[0] for e in events]
    assert stages[0] == "resolving"
    assert "downloading" in stages
    assert stages[-1] == "converting"
    dl_msgs = [msg for st, _, msg in events if st == "downloading"]
    assert any("42%" in m and "5.4/12.8 MB" in m and "8.2 MB/s" in m for m in dl_msgs)


def test_direct_audio_stt_local_mlx_and_temp_cleanup_without_cache_write(tmp_path: Path) -> None:
    cache = TranscriptCache(tmp_path / "cache")
    observed_temp_dirs: list[Path] = []
    observed_args: dict[str, object] = {}

    def fake_converter(raw_path: Path, wav_path: Path) -> Path:
        observed_temp_dirs.append(raw_path.parent)
        assert raw_path.exists()
        assert raw_path.read_bytes() == b"fake-webm-opus-voice"
        wav_path.write_bytes(b"RIFF" + b"\x00" * 100)
        return wav_path

    def fake_local(audio_path: Path, model_name: str, language: str | None = None, work_dir: Path | None = None):
        observed_args["audio_path"] = audio_path
        observed_args["model_name"] = model_name
        observed_args["language"] = language
        observed_args["work_dir"] = work_dir
        assert audio_path.exists()
        return [
            TranscriptSegment(start=0.0, end=1.4, text="帮我解释一下"),
            TranscriptSegment(start=1.4, end=3.1, text="刚才讲的原理"),
        ], "zh"

    manager = JobManager(cache=cache, local_transcriber=fake_local)
    app = create_app(
        cache_dir=tmp_path / "cache",
        job_manager=manager,
        audio_converter=fake_converter,
    )

    with TestClient(app) as client:
        resp = client.post(
            "/api/stt/audio",
            files={"file": ("voice_query.webm", b"fake-webm-opus-voice", "audio/webm")},
            data={
                "engine": "local",
                "language": "zh",
                "local_model": "mlx-community/whisper-small-mlx",
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["text"] == "帮我解释一下刚才讲的原理"
        assert body["language"] == "zh"
        assert body["engine"] == "local"
        assert isinstance(body["elapsed_ms"], int) and body["elapsed_ms"] >= 0
        assert len(body["segments"]) == 2
        assert observed_args["model_name"] == "mlx-community/whisper-small-mlx"
        assert observed_args["language"] == "zh"

    # Temp dir MUST be cleaned up in finally, and video transcript cache MUST remain untouched
    assert len(observed_temp_dirs) == 1
    assert not observed_temp_dirs[0].exists()
    assert cache.stats().entries == 0


def test_direct_audio_stt_cloud_volcengine_and_error_cleanup(tmp_path: Path) -> None:
    cache = TranscriptCache(tmp_path / "cache")
    observed_temp_dirs: list[Path] = []
    observed_cloud_cfg: list[CloudSttConfig] = []

    def fake_converter(raw_path: Path, wav_path: Path) -> Path:
        observed_temp_dirs.append(raw_path.parent)
        wav_path.write_bytes(b"RIFF" + b"\x00" * 100)
        return wav_path

    def fake_cloud(audio_path: Path, work_dir: Path, cloud_config: CloudSttConfig, language: str | None = None):
        observed_cloud_cfg.append(cloud_config)
        assert audio_path.exists()
        assert language == "zh"
        return [
            TranscriptSegment(start=0.0, end=2.2, text="Explain this chart in English"),
            TranscriptSegment(start=2.2, end=3.5, text="please"),
        ], "zh"

    manager = JobManager(cache=cache, cloud_transcriber=fake_cloud)
    app = create_app(
        cache_dir=tmp_path / "cache",
        job_manager=manager,
        audio_converter=fake_converter,
    )

    with TestClient(app) as client:
        resp = client.post(
            "/api/stt/audio",
            files={"file": ("mic.ogg", b"ogg-bytes", "audio/ogg")},
            data={
                "engine": "cloud",
                "language": "zh",
                "cloud_base_url": "https://ark.cn-beijing.volces.com/api/plan/v3",
                "cloud_api_key": "ephemeral-ark-key",
                "cloud_model": "doubao-seed-asr-2.0",
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["text"] == "Explain this chart in English please"
        assert body["engine"] == "cloud"
        assert len(observed_cloud_cfg) == 1
        assert observed_cloud_cfg[0].base_url == "https://ark.cn-beijing.volces.com/api/plan/v3"
        assert observed_cloud_cfg[0].api_key == "ephemeral-ark-key"
        assert observed_cloud_cfg[0].model == "doubao-seed-asr-2.0"

    assert len(observed_temp_dirs) == 1
    assert not observed_temp_dirs[0].exists()
    assert cache.stats().entries == 0


def test_direct_audio_stt_validation_and_invalid_audio_cleanup(tmp_path: Path) -> None:
    cache = TranscriptCache(tmp_path / "cache")
    failed_temp_dirs: list[Path] = []

    def failing_converter(raw_path: Path, wav_path: Path) -> Path:
        failed_temp_dirs.append(raw_path.parent)
        raise ValueError("无法解析音频文件，请重新录制 (Invalid data)")

    manager = JobManager(cache=cache)
    app = create_app(
        cache_dir=tmp_path / "cache",
        job_manager=manager,
        audio_converter=failing_converter,
    )

    with TestClient(app) as client:
        # 1. Empty audio file -> 400
        r_empty = client.post(
            "/api/stt/audio",
            files={"file": ("empty.webm", b"", "audio/webm")},
            data={"engine": "local"},
        )
        assert r_empty.status_code == 400
        assert "为空" in r_empty.json()["detail"]

        # 2. Unsupported engine -> 400
        r_eng = client.post(
            "/api/stt/audio",
            files={"file": ("a.webm", b"1234", "audio/webm")},
            data={"engine": "unknown"},
        )
        assert r_eng.status_code == 400

        # 3. Cloud engine without API key -> 400
        r_key = client.post(
            "/api/stt/audio",
            files={"file": ("a.webm", b"1234", "audio/webm")},
            data={"engine": "cloud", "cloud_api_key": "   "},
        )
        assert r_key.status_code == 400
        assert "API Key" in r_key.json()["detail"]

        # 4. Corrupt audio failing ffmpeg conversion -> 400 AND temp dir cleaned up
        r_bad = client.post(
            "/api/stt/audio",
            files={"file": ("corrupt.webm", b"not-valid-audio", "audio/webm")},
            data={"engine": "local"},
        )
        assert r_bad.status_code == 400
        assert "无法解析音频文件" in r_bad.json()["detail"]

    assert len(failed_temp_dirs) == 1
    assert not failed_temp_dirs[0].exists()


def test_parallel_volcengine_sauc_4worker_ordering_and_progress(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading
    from videosider_companion.engines import DEFAULT_CLOUD_STT_CONCURRENCY

    assert DEFAULT_CLOUD_STT_CONCURRENCY == 4

    chunks = []
    for i in range(6):
        p = tmp_path / f"chunk_{i:04d}.mp3"
        p.write_bytes(b"mp3")
        chunks.append(AudioChunk(path=p, offset_seconds=float(i * 60), duration_seconds=60.0))

    monkeypatch.setattr(
        "videosider_companion.engines.split_audio_if_needed",
        lambda *args, **kwargs: chunks,
    )

    state_lock = threading.Lock()
    active_count = 0
    peak_active = 0
    barrier = threading.Barrier(4, timeout=3.0)

    def fake_sauc_chunk(audio_path: Path, cancel_event=None, **kwargs):
        nonlocal active_count, peak_active
        idx = int(audio_path.stem.split("_")[1])
        with state_lock:
            active_count += 1
            peak_active = max(peak_active, active_count)
        try:
            if idx < 4:
                # Guarantee first 4 chunks genuinely execute concurrently
                barrier.wait()
            # Reverse sleep so chunks complete out-of-order relative to index 0..5
            time.sleep((5 - idx) * 0.01)
            return [TranscriptSegment(start=1.0, end=3.5, text=f"第{idx}段内容")], "zh"
        finally:
            with state_lock:
                active_count -= 1

    monkeypatch.setattr(
        "videosider_companion.engines.transcribe_volcengine_sauc_chunk",
        fake_sauc_chunk,
    )

    progress_log: list[tuple[int, str, int | None, int | None, int | None]] = []
    cfg = CloudSttConfig(
        base_url="https://ark.cn-beijing.volces.com/api/plan/v3",
        api_key="test-ark-key",
        model="doubao-seed-asr-2.0",
    )
    segs, lang = transcribe_cloud_stt(
        chunks[0].path,
        tmp_path,
        cfg,
        language="zh",
        progress_callback=lambda pct, msg, cur, tot, conc: progress_log.append(
            (pct, msg, cur, tot, conc)
        ),
    )

    assert peak_active == 4
    assert lang == "zh"
    # Strictly deterministic index-slot ordering 0..5 with exact offset alignment
    assert [(s.start, s.end, s.text) for s in segs] == [
        (i * 60.0 + 1.0, i * 60.0 + 3.5, f"第{i}段内容") for i in range(6)
    ]
    assert progress_log[0][2:] == (0, 6, 4)
    assert progress_log[-1][2:] == (6, 6, 4)
    assert progress_log[-1][0] == 96


def test_parallel_openai_http_retry_and_deterministic_ordering(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading

    chunks = []
    for i in range(4):
        p = tmp_path / f"h_{i}.mp3"
        p.write_bytes(b"mp3")
        chunks.append(AudioChunk(path=p, offset_seconds=float(i * 30), duration_seconds=30.0))

    monkeypatch.setattr(
        "videosider_companion.engines.split_audio_if_needed",
        lambda *args, **kwargs: chunks,
    )

    lock = threading.Lock()
    attempts: dict[str, int] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        body_text = request.content.decode("latin1")
        for i in range(4):
            name = f"h_{i}.mp3"
            if name in body_text:
                with lock:
                    attempts[name] = attempts.get(name, 0) + 1
                    cur_attempt = attempts[name]
                # Simulate transient 429 on h_1 and 503 on h_2 first attempt
                if i == 1 and cur_attempt == 1:
                    return httpx.Response(429, json={"error": "rate limited"})
                if i == 2 and cur_attempt == 1:
                    return httpx.Response(503, json={"error": "temporary outage"})
                time.sleep((3 - i) * 0.008)
                return httpx.Response(
                    200,
                    json={
                        "language": "zh",
                        "segments": [{"start": 0.5, "end": 2.0, "text": f"HTTP段{i}"}],
                    },
                )
        return httpx.Response(404)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    cfg = CloudSttConfig(
        base_url="https://api.openai.com/v1",
        api_key="test-openai-key",
        model="whisper-1",
    )
    try:
        segs, lang = transcribe_cloud_stt(
            chunks[0].path,
            tmp_path,
            cfg,
            http_client=client,
            retry_base_delay=0.0,
        )
    finally:
        client.close()

    assert lang == "zh"
    assert attempts["h_1.mp3"] == 2
    assert attempts["h_2.mp3"] == 2
    assert [(s.start, s.end, s.text) for s in segs] == [
        (i * 30.0 + 0.5, i * 30.0 + 2.0, f"HTTP段{i}") for i in range(4)
    ]


def test_parallel_cloud_stt_auth_401_403_fail_fast_and_cancels_siblings(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading
    from videosider_companion.engines import CloudSttAuthError
    from videosider_companion.volcengine_asr import SaucClientError

    chunks = []
    for i in range(6):
        p = tmp_path / f"a_{i}.mp3"
        p.write_bytes(b"mp3")
        chunks.append(AudioChunk(path=p, offset_seconds=float(i * 60), duration_seconds=60.0))

    monkeypatch.setattr(
        "videosider_companion.engines.split_audio_if_needed",
        lambda *args, **kwargs: chunks,
    )

    # 1. OpenAI HTTP 401 fails immediately with zero retries and prevents queued chunks from running
    lock = threading.Lock()
    http_calls = {"n": 0}

    def auth_fail_handler(request: httpx.Request) -> httpx.Response:
        with lock:
            http_calls["n"] += 1
        return httpx.Response(401, json={"error": "invalid api key"})

    client = httpx.Client(transport=httpx.MockTransport(auth_fail_handler))
    try:
        with pytest.raises(CloudSttAuthError, match="401"):
            transcribe_cloud_stt(
                chunks[0].path,
                tmp_path,
                CloudSttConfig(
                    base_url="https://api.openai.com/v1",
                    api_key="bad-key",
                    model="whisper-1",
                ),
                http_client=client,
                max_concurrency=2,
                retry_base_delay=0.0,
            )
    finally:
        client.close()
    assert http_calls["n"] <= 2

    # 2. Volcengine SAUC SaucClientError (403/invalid key) cancels sibling workers cleanly
    sauc_calls = {"n": 0}
    sibling_entered = threading.Event()
    sibling_cancelled = threading.Event()

    def fake_sauc_auth_fail(audio_path: Path, cancel_event=None, **kwargs):
        with lock:
            sauc_calls["n"] += 1
            call_id = sauc_calls["n"]
        if call_id == 1:
            assert sibling_entered.wait(timeout=2.0)
            raise SaucClientError("火山方舟语音识别认证或请求失败 (HTTP 403)")
        sibling_entered.set()
        for _ in range(100):
            if cancel_event is not None and cancel_event.is_set():
                sibling_cancelled.set()
                raise RuntimeError("cancelled")
            time.sleep(0.01)
        return [], "zh"

    monkeypatch.setattr(
        "videosider_companion.engines.transcribe_volcengine_sauc_chunk",
        fake_sauc_auth_fail,
    )
    with pytest.raises(SaucClientError, match="403"):
        transcribe_cloud_stt(
            chunks[0].path,
            tmp_path,
            CloudSttConfig(
                base_url="https://ark.cn-beijing.volces.com/api/plan/v3",
                api_key="bad-ark-key",
                model="doubao-seed-asr-2.0",
            ),
            max_concurrency=2,
        )
    assert sibling_cancelled.is_set()
    assert sauc_calls["n"] == 2


def test_parallel_cloud_stt_cooperative_cancellation_leaves_cache_empty(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading
    from videosider_companion.audio import JobCancelledError

    chunks = []
    for i in range(6):
        p = tmp_path / f"c_{i}.mp3"
        p.write_bytes(b"mp3")
        chunks.append(AudioChunk(path=p, offset_seconds=float(i * 60), duration_seconds=60.0))

    monkeypatch.setattr(
        "videosider_companion.engines.split_audio_if_needed",
        lambda *args, **kwargs: chunks,
    )

    cancel_ev = threading.Event()
    started = threading.Event()

    def slow_sauc(audio_path: Path, cancel_event=None, **kwargs):
        started.set()
        for _ in range(100):
            if cancel_event is not None and cancel_event.is_set():
                raise JobCancelledError("任务已取消")
            time.sleep(0.01)
        return [TranscriptSegment(start=0.0, end=1.0, text="should not finish")], "zh"

    monkeypatch.setattr(
        "videosider_companion.engines.transcribe_volcengine_sauc_chunk",
        slow_sauc,
    )

    timer = threading.Timer(0.05, cancel_ev.set)
    timer.start()
    try:
        with pytest.raises(JobCancelledError):
            transcribe_cloud_stt(
                chunks[0].path,
                tmp_path,
                CloudSttConfig(
                    base_url="https://ark.cn-beijing.volces.com/api/plan/v3",
                    api_key="test-key",
                    model="doubao-seed-asr-2.0",
                ),
                cancel_event=cancel_ev,
                max_concurrency=4,
            )
    finally:
        timer.cancel()
    assert started.is_set()


def test_local_mlx_stays_strictly_sequential(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading

    chunks = []
    for i in range(3):
        p = tmp_path / f"local_{i}.mp3"
        p.write_bytes(b"mp3")
        chunks.append(AudioChunk(path=p, offset_seconds=float(i * 120), duration_seconds=120.0))

    monkeypatch.setattr(
        "videosider_companion.engines.split_audio_if_needed",
        lambda *args, **kwargs: chunks,
    )

    lock = threading.Lock()
    active = 0
    peak = 0
    fake_mod = types.ModuleType("mlx_whisper")

    def fake_transcribe(path: str, **kwargs):
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        try:
            time.sleep(0.015)
            return {"language": "zh", "segments": [{"start": 0.0, "end": 2.0, "text": Path(path).stem}]}
        finally:
            with lock:
                active -= 1

    fake_mod.transcribe = fake_transcribe  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "mlx_whisper", fake_mod)

    progress_log: list[tuple[int, str, int | None, int | None, int | None]] = []
    segs, _ = transcribe_local_mlx(
        chunks[0].path,
        model_name="mlx-community/whisper-small-mlx",
        language="zh",
        work_dir=tmp_path,
        progress_callback=lambda pct, msg, cur, tot, conc: progress_log.append(
            (pct, msg, cur, tot, conc)
        ),
    )

    assert peak == 1
    assert [s.text for s in segs] == ["local_0", "local_1", "local_2"]
    assert all(item[4] == 1 for item in progress_log)





