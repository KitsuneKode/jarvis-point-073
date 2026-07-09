#!/usr/bin/env bash
# Train hey_normie wakeword via livekit-wakeword and install ONNX into models/livekit/
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

CONFIG="${1:-configs/hey_normie.yaml}"
MODE="${2:-smoke}" # smoke | prod

if [[ "$MODE" == "prod" ]]; then
  CONFIG="configs/hey_normie.prod.yaml"
fi

echo "==> Using config: $CONFIG"

# Ensure train extras are available
uv add "livekit-wakeword[train,eval,export,listener]" || true

echo "==> Setup (download embedding models / backgrounds)"
uv run livekit-wakeword setup --config "$CONFIG" || \
  uv run python -m livekit.wakeword setup --config "$CONFIG" || \
  echo "WARN: setup command failed or unavailable; continuing if data already present"

echo "==> Train pipeline"
if uv run livekit-wakeword run "$CONFIG"; then
  :
elif uv run python -m livekit.wakeword run "$CONFIG"; then
  :
else
  echo "ERROR: livekit-wakeword CLI not available. Install with:"
  echo "  uv add 'livekit-wakeword[train,eval,export,listener]'"
  exit 1
fi

# Find exported onnx
OUT_DIR=$(python3 - <<'PY' "$CONFIG"
import sys, yaml
from pathlib import Path
cfg = yaml.safe_load(Path(sys.argv[1]).read_text())
print(cfg.get("output_dir", "./output"))
PY
)

ONNX=$(find "$OUT_DIR" -name 'hey_normie*.onnx' -o -name '*.onnx' 2>/dev/null | head -n 1 || true)
if [[ -z "${ONNX}" ]]; then
  echo "ERROR: no ONNX found under $OUT_DIR"
  exit 1
fi

mkdir -p models/livekit
cp -f "$ONNX" models/livekit/hey_normie.onnx
echo "==> Installed models/livekit/hey_normie.onnx from $ONNX"

# Optional eval
uv run livekit-wakeword eval "$CONFIG" -m models/livekit/hey_normie.onnx 2>/dev/null || true
echo "==> Done"
