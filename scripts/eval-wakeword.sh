#!/usr/bin/env bash
# Lightweight wakeword eval helper: run worker and count wake events for N seconds.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

SECONDS_TO_RUN="${1:-30}"
MODEL="${WAKE_MODEL:-models/livekit/hey_normie.onnx}"
if [[ ! -f "$MODEL" ]]; then
  MODEL="models/livekit/hey_livekit.onnx"
fi

echo "Listening for ${SECONDS_TO_RUN}s with model=$MODEL"
echo "Say the wake phrase; Ctrl+C to stop early."

tmp=$(mktemp)
WAKE_MODEL="$MODEL" timeout "${SECONDS_TO_RUN}" uv run python workers/wakeword-livekit.py >"$tmp" 2>/tmp/wake-stderr.txt || true

wakes=$(grep -c '"type": "wake"' "$tmp" || true)
echo "Wake events: $wakes"
echo "Log: $tmp"
grep '"type": "wake"' "$tmp" || true
