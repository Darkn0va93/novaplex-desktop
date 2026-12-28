#!/usr/bin/env bash
# Fetch + trim the bundled mpv into resources/mpv (idempotent).
#
# Source: JJenkx/mpv-atmos-patched "stock" variant — a portable, fully
# self-contained mpv (bundles its own FFmpeg + all codec libraries, so it
# depends on nothing preinstalled on the target system) with TrueHD/Atmos
# passthrough compiled in. Passthrough is COMMENTED OUT in its default
# config, so out-of-box behaviour is normal PCM output.
#
# The tarball extracts to ~479MB; we trim it to ~98MB by dropping static
# archives (.a/.la — never needed at runtime), docs, the Vulkan registry
# database, non-Linux uosc helper binaries, and debug symbols.
set -euo pipefail
cd "$(dirname "$0")/.."

URL="https://github.com/JJenkx/mpv-atmos-patched/releases/download/v0.1.8/mpv-atmos-stock-linux-x86_64.tar.xz"
SHA="02940989253cdd7411de6821bfae3c238d3ade60e02b19db1f0ea6629d749eb7"
DEST="resources/mpv"

if [ -x "$DEST/bin/mpv" ] && [ -f "$DEST/.fetched-sha" ] && \
   [ "$(cat "$DEST/.fetched-sha")" = "$SHA" ]; then
  echo "==> resources/mpv already present (sha ${SHA:0:12}…)"
  exit 0
fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

echo "==> downloading mpv tarball (85 MB)"
curl -fsSL -o "$TMP/mpv.tar.xz" "$URL"
echo "$SHA  $TMP/mpv.tar.xz" | sha256sum -c -

echo "==> extracting + trimming"
tar xf "$TMP/mpv.tar.xz" -C "$TMP"
SRC="$TMP/mpv-atmos-stock-linux-x86_64"
rm -rf "$DEST"
mkdir -p "$DEST"
cp -a "$SRC"/. "$DEST"/

rm -f "$DEST"/lib/*.a "$DEST"/lib/*.la
rm -rf "$DEST/share/vulkan" "$DEST/share/doc"
rm -f "$DEST/portable_config/scripts/uosc/bin/ziggy-windows.exe" \
      "$DEST/portable_config/scripts/uosc/bin/ziggy-darwin"
strip --strip-debug "$DEST"/lib/*.so* "$DEST"/bin/mpv "$DEST"/bin/ffmpeg \
      "$DEST"/bin/ffprobe 2>/dev/null || true

chmod +x "$DEST"/bin/mpv "$DEST"/bin/ffmpeg "$DEST"/bin/ffprobe
echo "$SHA" > "$DEST/.fetched-sha"

echo "==> resources/mpv ready:"
du -sh "$DEST"