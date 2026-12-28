#!/usr/bin/env bash
# Build the N0VAPlex Desktop AppImage.
#
# Produces dist/N0VAPlex Desktop-<version>.AppImage via electron-builder.
# Run from the repo root: ./scripts/build-appimage.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -d node_modules ]; then
  echo "==> installing dependencies"
  npm install --no-audit --no-fund
fi

echo "==> fetching bundled mpv (resources/mpv)"
bash scripts/fetch-mpv.sh

echo "==> building AppImage"
npx electron-builder --linux AppImage

echo
echo "==> artifacts:"
ls -lh dist/*.AppImage 2>/dev/null || true