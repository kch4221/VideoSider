#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXT_DIR="$ROOT_DIR/extension"

echo "[VideoSider] Building Chrome MV3 extension..."
cd "$EXT_DIR"
if [ ! -d "node_modules" ]; then
  npm install
fi
npm run build
echo "[VideoSider] Ready to load unpacked in Chrome: $EXT_DIR/dist"
