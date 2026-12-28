#!/usr/bin/env bash
# Run the N0VAPlex Desktop headless smoke test and report the authoritative
# result from smoke-result.json (the app process' own exit code is not
# trustworthy under xvfb/software-GL, where GPU & network-service children can
# outlive the main process).
#
# Usage:
#   scripts/smoke-test.sh <server-url> <download-url> [cache-dir] [out-dir] [binary]
#
# Defaults: binary = dist/linux-unpacked/novaplex-desktop
# Exit code: 0 if smoke-result.json reports ok:true, else 1.
set -u

SERVER="${1:?server url required, e.g. http://127.0.0.1:8099}"
DOWNLOAD_URL="${2:?download url required, e.g. http://127.0.0.1:8099/api/stream/5?download=1}"
CACHE_DIR="${3:-$HOME/Videos/N0VAPlex}"
OUT_DIR="${4:-$(pwd)/.smoke-out}"
BIN="${5:-$(pwd)/dist/linux-unpacked/novaplex-desktop}"

rm -rf "$OUT_DIR" "$CACHE_DIR"
mkdir -p "$OUT_DIR" "$CACHE_DIR"

# Launch in its own session so we can kill the whole process tree afterwards.
setsid env \
  NOVAPLEX_DESKTOP_SERVER="$SERVER" \
  NOVAPLEX_DESKTOP_CACHE="$CACHE_DIR" \
  NOVAPLEX_DESKTOP_SMOKE_DOWNLOAD="$DOWNLOAD_URL" \
  xvfb-run -a "$BIN" --no-sandbox --smoke-test="$OUT_DIR" >"$OUT_DIR/app.log" 2>&1 &
LAUNCH_PID=$!

RESULT="$OUT_DIR/smoke-result.json"
for _ in $(seq 1 60); do
  sleep 1
  [ -f "$RESULT" ] && break
done

# Give the download + cache-list steps a moment to finish writing.
sleep 2

# Tear down the whole process tree regardless of exit state.
kill -TERM -- "-$LAUNCH_PID" 2>/dev/null
sleep 1
kill -KILL -- "-$LAUNCH_PID" 2>/dev/null

if [ ! -f "$RESULT" ]; then
  echo "SMOKE FAIL: no smoke-result.json produced"
  echo "--- app.log (tail) ---"
  grep -vE "Fontconfig" "$OUT_DIR/app.log" 2>/dev/null | tail -20
  exit 1
fi

echo "--- smoke steps ---"
python3 - "$RESULT" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
for s in d.get("steps", []):
    print(("PASS " if s["ok"] else "FAIL ") + s["name"] + (" :: " + s["info"] if s.get("info") else ""))
print("RESULT ok=%s" % d.get("ok"))
sys.exit(0 if d.get("ok") else 1)
PY
status=$?

echo "screenshots: $OUT_DIR/*.png"
exit $status