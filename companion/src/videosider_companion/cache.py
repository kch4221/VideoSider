from __future__ import annotations

import json
import re
from pathlib import Path

from .models import CacheStats, TranscriptionResult


class TranscriptCache:
    """Disk-backed JSON transcript cache keyed by (platform, video_id)."""

    def __init__(self, cache_dir: Path) -> None:
        self.cache_dir = cache_dir
        self.cache_dir.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def _safe_key(platform: str, video_id: str) -> str:
        raw = f"{platform}__{video_id}"
        return re.sub(r"[^a-zA-Z0-9._-]+", "_", raw)

    def _entry_path(self, platform: str, video_id: str) -> Path:
        return self.cache_dir / f"{self._safe_key(platform, video_id)}.json"

    def get(self, platform: str, video_id: str) -> TranscriptionResult | None:
        path = self._entry_path(platform, video_id)
        if not path.exists():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            return TranscriptionResult.model_validate(data)
        except Exception:
            return None

    def set(self, platform: str, video_id: str, result: TranscriptionResult) -> Path:
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        path = self._entry_path(platform, video_id)
        tmp_path = path.with_suffix(".tmp")
        tmp_path.write_text(result.model_dump_json(indent=2), encoding="utf-8")
        tmp_path.replace(path)
        return path

    def stats(self) -> CacheStats:
        if not self.cache_dir.exists():
            return CacheStats(entries=0, size_bytes=0)
        files = list(self.cache_dir.glob("*.json"))
        total_size = sum(f.stat().st_size for f in files if f.is_file())
        return CacheStats(entries=len(files), size_bytes=total_size)

    def clear(self) -> int:
        if not self.cache_dir.exists():
            return 0
        count = 0
        for f in self.cache_dir.glob("*.json"):
            try:
                f.unlink()
                count += 1
            except OSError:
                pass
        return count
