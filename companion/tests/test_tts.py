from __future__ import annotations

import base64
import json
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from videosider_companion.app import create_app
from videosider_companion.models import TtsSynthesizeRequest
from videosider_companion.tts import (
    TtsClientError,
    TtsDiskCache,
    VOLCENGINE_PLAN_TTS_UNIDIRECTIONAL_URL,
    build_openai_tts_url,
    parse_volcengine_ndjson_audio,
    resolve_volcengine_tts_resource_id,
    resolve_volcengine_tts_url,
    speed_to_volcengine_speech_rate,
    synthesize_openai_tts,
    synthesize_volcengine_tts,
)


def test_volcengine_tts_helpers() -> None:
    assert resolve_volcengine_tts_url(None) == VOLCENGINE_PLAN_TTS_UNIDIRECTIONAL_URL
    assert (
        resolve_volcengine_tts_url("https://ark.cn-beijing.volces.com/api/plan/v3")
        == VOLCENGINE_PLAN_TTS_UNIDIRECTIONAL_URL
    )
    assert (
        resolve_volcengine_tts_url(
            "https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional/"
        )
        == "https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional"
    )
    assert resolve_volcengine_tts_resource_id("doubao-seed-tts-2.0") == "seed-tts-2.0"
    assert resolve_volcengine_tts_resource_id("seed-tts-2.0") == "seed-tts-2.0"
    assert resolve_volcengine_tts_resource_id("volc.service_type.10029") == "volc.service_type.10029"
    assert speed_to_volcengine_speech_rate(1.0) == 0
    assert speed_to_volcengine_speech_rate(1.15) == 15
    assert speed_to_volcengine_speech_rate(0.5) == -50
    assert speed_to_volcengine_speech_rate(2.5) == 100


def test_build_openai_tts_url_variants() -> None:
    assert build_openai_tts_url(None) == "https://api.openai.com/v1/audio/speech"
    assert build_openai_tts_url("https://api.openai.com/v1") == "https://api.openai.com/v1/audio/speech"
    assert build_openai_tts_url("https://proxy.example.com") == "https://proxy.example.com/v1/audio/speech"
    assert (
        build_openai_tts_url("https://proxy.example.com/custom/audio/speech")
        == "https://proxy.example.com/custom/audio/speech"
    )


def test_parse_volcengine_ndjson_audio_success_and_error() -> None:
    part1 = base64.b64encode(b"ID3part1").decode("ascii")
    part2 = base64.b64encode(b"part2mp3").decode("ascii")
    ndjson = "\n".join(
        [
            json.dumps({"code": 0, "message": "", "data": part1}),
            json.dumps({"code": 0, "message": "", "data": part2}),
            json.dumps({"code": 20000000, "message": "OK", "data": None}),
        ]
    )
    assert parse_volcengine_ndjson_audio(ndjson) == b"ID3part1part2mp3"

    err_ndjson = json.dumps({"code": 55000000, "message": "resource mismatch"})
    with pytest.raises(TtsClientError, match="55000000"):
        parse_volcengine_ndjson_audio(err_ndjson)


def test_synthesize_volcengine_tts_mocked(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, object] = {}

    def fake_post(url: str, *, json: dict, headers: dict, timeout: float):
        captured["url"] = url
        captured["json"] = json
        captured["headers"] = headers
        body = "\n".join(
            [
                '{"code":0,"message":"","data":"'
                + base64.b64encode(b"ID3mock-volc-audio").decode("ascii")
                + '"}',
                '{"code":20000000,"message":"OK"}',
            ]
        )
        return httpx.Response(200, text=body)

    monkeypatch.setattr("videosider_companion.tts.httpx.post", fake_post)

    audio = synthesize_volcengine_tts(
        text="前方高能喵！",
        api_key="test-ark-key",
        model="doubao-seed-tts-2.0",
        voice=None,
        speed=1.1,
    )
    assert audio == b"ID3mock-volc-audio"
    assert captured["url"] == VOLCENGINE_PLAN_TTS_UNIDIRECTIONAL_URL
    headers = captured["headers"]
    assert isinstance(headers, dict)
    assert headers["X-Api-Key"] == "test-ark-key"
    assert headers["X-Api-Resource-Id"] == "seed-tts-2.0"
    req_json = captured["json"]
    assert isinstance(req_json, dict)
    assert req_json["req_params"]["speaker"] == "zh_female_xiaohe_uranus_bigtts"
    assert req_json["req_params"]["audio_params"]["speech_rate"] == 10


def test_synthesize_openai_tts_mocked(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, object] = {}

    def fake_post(url: str, *, json: dict, headers: dict, timeout: float):
        captured["url"] = url
        captured["json"] = json
        captured["headers"] = headers
        return httpx.Response(200, content=b"ID3mock-openai-mp3")

    monkeypatch.setattr("videosider_companion.tts.httpx.post", fake_post)

    audio = synthesize_openai_tts(
        text="Hello companion",
        api_key="sk-test",
        base_url="https://api.openai.com/v1",
        model="tts-1",
        voice="nova",
        speed=1.05,
    )
    assert audio == b"ID3mock-openai-mp3"
    assert captured["url"] == "https://api.openai.com/v1/audio/speech"
    assert captured["headers"] == {
        "Content-Type": "application/json",
        "Authorization": "Bearer sk-test",
    }
    assert captured["json"] == {
        "model": "tts-1",
        "input": "Hello companion",
        "voice": "nova",
        "response_format": "mp3",
        "speed": 1.05,
    }


def test_tts_endpoint_cache_hit_miss_and_errors(tmp_path: Path) -> None:
    calls: list[TtsSynthesizeRequest] = []

    def fake_synth(req: TtsSynthesizeRequest) -> tuple[bytes, str]:
        calls.append(req)
        if req.api_key == "bad":
            raise TtsClientError("无效 API Key")
        if req.api_key == "boom":
            raise RuntimeError("上游网关 503")
        return b"ID3cached-bytes-" + req.text.encode("utf-8"), "audio/mpeg"

    app = create_app(
        cache_dir=tmp_path / "transcripts",
        tts_cache_dir=tmp_path / "tts",
        tts_synthesizer=fake_synth,
    )
    client = TestClient(app)

    payload = {
        "text": "这波操作也太秀了吧！",
        "provider": "volcengine",
        "api_key": "ok-key",
        "model": "doubao-seed-tts-2.0",
        "speed": 1.0,
    }

    r1 = client.post("/api/tts/synthesize", json=payload)
    assert r1.status_code == 200
    assert r1.headers["x-tts-cache"] == "miss"
    assert r1.headers["content-type"].startswith("audio/mpeg")
    assert r1.content.startswith(b"ID3cached-bytes-")
    assert len(calls) == 1

    # Explicit default speaker zh_female_xiaohe_uranus_bigtts shares cache key with omitted voice
    r2 = client.post(
        "/api/tts/synthesize",
        json={**payload, "voice": "zh_female_xiaohe_uranus_bigtts"},
    )
    assert r2.status_code == 200
    assert r2.headers["x-tts-cache"] == "hit"
    assert r2.content == r1.content
    assert len(calls) == 1

    # Empty text -> 400
    r_empty = client.post("/api/tts/synthesize", json={**payload, "text": "   "})
    assert r_empty.status_code == 400

    # Client auth error -> 400
    r_bad = client.post(
        "/api/tts/synthesize",
        json={**payload, "text": "换一句", "api_key": "bad"},
    )
    assert r_bad.status_code == 400
    assert "无效 API Key" in r_bad.json()["detail"]

    # Upstream transient error -> 502
    r_boom = client.post(
        "/api/tts/synthesize",
        json={**payload, "text": "再换一句", "api_key": "boom"},
    )
    assert r_boom.status_code == 502


def test_tts_disk_cache_eviction(tmp_path: Path) -> None:
    cache = TtsDiskCache(tmp_path / "tts", max_entries=2, max_bytes=1024)
    cache.set("k1", "mp3", b"a" * 100)
    cache.set("k2", "mp3", b"b" * 100)
    cache.set("k3", "mp3", b"c" * 100)
    remaining = list((tmp_path / "tts").glob("*.mp3"))
    assert len(remaining) == 2
