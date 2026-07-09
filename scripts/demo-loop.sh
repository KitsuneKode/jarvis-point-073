#!/usr/bin/env bash
# Demo the Normie harness end-to-end (dry-run by default).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

MODE="${1:-dry}"

if [[ "$MODE" == "dry" ]]; then
  echo "==> Dry-run harness (mock providers)"
  bun run harness -- --dry-run --once
  exit 0
fi

if [[ "$MODE" == "live" ]]; then
  echo "==> Live harness (requires mic + API keys)"
  echo "    DEEPSEEK_API_KEY, CARTESIA_API_KEY, and OPENAI_API_KEY or ANTHROPIC_API_KEY"
  bun run harness
  exit 0
fi

echo "Usage: $0 [dry|live]"
exit 1
