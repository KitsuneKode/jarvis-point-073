# jarvis-point-073

Local wake word detector for a Jarvis-style voice assistant. Listens on your microphone and emits events when it hears the wake phrase.

The default model is the bundled **hey_livekit** ONNX file (`models/livekit/hey_livekit.onnx`). You can also use built-in openWakeWord models such as `hey_jarvis`.

## Requirements

- [Bun](https://bun.com) (CLI wrapper)
- [uv](https://docs.astral.sh/uv/) (Python environment)
- A working microphone
- Linux/macOS: PortAudio dev libraries for PyAudio

```bash
# Debian/Ubuntu
sudo apt-get install portaudio19-dev libasound2-dev
```

## Setup

```bash
bun install
uv sync
bun run setup    # downloads openWakeWord embedding/VAD support models (~10 MB)
```

## Quick start

```bash
# List microphones
bun run devices

# Check mic levels (3 second recording)
bun run test-mic

# Start listening (default: hey_livekit)
bun run listen

# More sensitive, with live score debug output
bun run listen --threshold 0.45 --debug-scores

# Pick a specific mic by id or name substring
bun run listen --device 1
bun run listen --device "USB"

# Use a different wake model
bun run listen --model hey_jarvis

# Offline score a WAV (no microphone required)
bun run score-file testdata/hey_livekit_16k.wav
bun run score-file testdata/hello_world_16k.wav --threshold 0.55
```

Press `Ctrl+C` to stop.

## Backends

| Backend | Command flag | Notes |
|---------|--------------|-------|
| **openwakeword** (default) | `--backend openwakeword` | Device selection, mic test, model download |
| **livekit** | `--backend livekit` | Uses bundled LiveKit inference; default input device only |

Direct Python usage (without Bun):

```bash
uv run python workers/wakeword.py --list-devices
uv run python workers/wakeword.py --model models/livekit/hey_livekit.onnx
```

## Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `WAKE_MODEL` | `models/livekit/hey_livekit.onnx` | Model name or `.onnx` path |
| `WAKE_DEVICE` | _(system default)_ | Input device id or name substring |
| `WAKE_THRESHOLD` | `0.55` | Detection threshold (lower = more sensitive) |
| `WAKE_COOLDOWN` | `1.5` | Seconds to ignore repeat triggers |
| `WAKE_SAMPLE_RATE` | `16000` | Audio sample rate |

## Output

Workers print newline-delimited JSON to stdout. The Bun CLI formats the important events for humans:

```json
{"type":"ready","keyword":"hey_livekit"}
{"type":"wake","keyword":"hey_livekit","score":0.87,"timestamp":1710000000.0}
```

## Tests

```bash
bun test                 # unit + offline detection integration tests
bun run test:integration # same suite, explicit name
```

Integration tests score bundled `testdata/*.wav` clips against `hey_livekit.onnx`
so detection can be verified without a microphone.

## Troubleshooting

**No microphone found**

Run `bun run devices` and pass `--device <id>` for the mic you want.

**Model download failed / missing ONNX**

Run `bun run setup` or start once without `--no-download`.

**PyAudio build failed on Linux**

Install `portaudio19-dev` and re-run `uv sync`.

**LiveKit backend ignores `--device`**

Use the default openwakeword backend for explicit device selection.
