#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPANION_DIR="$ROOT_DIR/companion"

HOST="${VIDEOSIDER_HOST:-127.0.0.1}"
PORT="${VIDEOSIDER_PORT:-18425}"

echo "[VideoSider] Starting Local STT Companion on http://${HOST}:${PORT} ..."
cd "$COMPANION_DIR"
exec uv run uvicorn videosider_companion.app:app --host "$HOST" --port "$PORT"
