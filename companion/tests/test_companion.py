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

