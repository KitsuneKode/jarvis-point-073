# Normie Voice Conversation Harness

Local desktop voice harness: **hey normie** wakeword → STT → fast/complex LLM router → dual response (short voice + detailed text).

## Quick start (dry-run, no mic/API keys)

```bash
bun install
bun test
bun run harness -- --dry-run --once
# or
./scripts/demo-loop.sh dry
```

## Live loop

```bash
# Python workers
uv sync
# optional: uv sync --extra play

export DEEPSEEK_API_KEY=...
export CARTESIA_API_KEY=...
export OPENAI_API_KEY=...          # complex path + TTS fallback
# or: export ANTHROPIC_API_KEY=... and COMPLEX_LLM_PROVIDER=anthropic

# Wake model (train first, or temporary fallback to hey_livekit.onnx)
export WAKE_MODEL=models/livekit/hey_normie.onnx

bun run harness
```

## Train "hey normie" wakeword (LiveKit)

```bash
# system: espeak-ng ffmpeg portaudio sox (and a GPU for prod)
chmod +x scripts/*.sh
./scripts/train-hey-normie.sh configs/hey_normie.yaml smoke
# production-quality:
./scripts/train-hey-normie.sh configs/hey_normie.prod.yaml prod
```

Until a custom model is trained, the LiveKit worker falls back to `models/livekit/hey_livekit.onnx` if `hey_normie.onnx` is missing.

## Architecture

- **Bun orchestrator** (`src/`) — session state machine, router, dual response, provider ports
- **Python workers** (`workers/`) — wakeword, STT capture/transcribe, TTS playback (NDJSON on stdout)
- **Config** — `config/harness.json` + env overrides

Providers are swappable: DeepSeek (fast), OpenAI/Claude (complex), Cartesia TTS (OpenAI TTS fallback), local faster-whisper STT.

## Scripts

| Command | Purpose |
|---------|---------|
| `bun run harness` | Start harness |
| `bun test` | Unit + harness dry-run tests |
| `./scripts/demo-loop.sh dry\|live` | Demo |
| `./scripts/train-hey-normie.sh` | Train/export ONNX |
| `./scripts/eval-wakeword.sh 30` | Count wake events for 30s |

## Dual response contract

LLMs return JSON:

```json
{
  "voice_line": "short natural spoken line",
  "text_body": "detailed text / lists / code",
  "follow_up": true
}
```

Voice is expression (ack + one-liner); detail stays in text.
