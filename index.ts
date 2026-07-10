#!/usr/bin/env bun
import {
  type Backend,
  formatEvent,
  runWorker,
  type WorkerEvent,
} from "./src/worker.ts";

const HELP = `
Jarvis wake word detector

Usage:
  bun run index.ts listen [options]     Start listening for the wake word
  bun run index.ts devices [options]    List microphone input devices
  bun run index.ts test-mic [options]   Record a short sample and check levels
  bun run index.ts score-file <wav>     Score a WAV offline (no mic required)
  bun run index.ts setup                Download openWakeWord support models

Options (listen / devices / test-mic / score-file):
  --backend <name>     openwakeword (default) or livekit
  --model <path>       Wake word model (default: models/livekit/hey_livekit.onnx)
  --device <id|name>   Input device id or name substring
  --threshold <num>    Detection threshold (default: 0.55 openwakeword, 0.5 livekit)
  --cooldown <sec>     Ignore repeats for N seconds after a wake (default: 1.5)
  --debug-scores       Print live confidence scores (openwakeword only)
  --no-download        Skip automatic model download on startup
  --audio-file <wav>   WAV path for score-file (also accepted as positional)

Environment:
  WAKE_MODEL, WAKE_DEVICE, WAKE_THRESHOLD, WAKE_COOLDOWN, WAKE_SAMPLE_RATE

Examples:
  bun run setup
  bun run devices
  bun run listen
  bun run listen --device 1 --debug-scores
  bun run listen --model hey_jarvis --threshold 0.45
  bun run score-file testdata/hey_livekit_16k.wav
`.trim();

type ParsedArgs = {
  command: string;
  backend: Backend;
  model?: string;
  device?: string;
  threshold?: string;
  cooldown?: string;
  audioFile?: string;
  debugScores: boolean;
  noDownload: boolean;
  help: boolean;
};

function parseArgs(argv: string[]): ParsedArgs {
  const [command = "help", ...rest] = argv;
  const parsed: ParsedArgs = {
    command,
    backend: "openwakeword",
    debugScores: false,
    noDownload: false,
    help: false,
  };

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!arg) continue;

    switch (arg) {
      case "--help":
      case "-h":
        parsed.help = true;
        break;
      case "--backend":
        parsed.backend = rest[++i] as Backend;
        break;
      case "--model":
        parsed.model = rest[++i];
        break;
      case "--device":
        parsed.device = rest[++i];
        break;
      case "--threshold":
        parsed.threshold = rest[++i];
        break;
      case "--cooldown":
        parsed.cooldown = rest[++i];
        break;
      case "--audio-file":
        parsed.audioFile = rest[++i];
        break;
      case "--debug-scores":
        parsed.debugScores = true;
        break;
      case "--no-download":
        parsed.noDownload = true;
        break;
      default:
        if (!arg.startsWith("-") && !parsed.audioFile) {
          parsed.audioFile = arg;
          break;
        }
        console.error(`Unknown option: ${arg}`);
        parsed.help = true;
    }
  }

  if (parsed.backend !== "openwakeword" && parsed.backend !== "livekit") {
    throw new Error(`Invalid backend: ${parsed.backend}`);
  }

  return parsed;
}

function handleEvent(event: WorkerEvent, verbose: boolean): void {
  if (event.type === "boot" && !verbose) return;

  const formatted = formatEvent(event);
  if (!formatted) return;

  if (event.type === "error") {
    console.error(formatted);
    return;
  }

  console.log(formatted);
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.length === 0 || rawArgs.includes("--help") || rawArgs.includes("-h")) {
    console.log(HELP);
    return;
  }

  const args = parseArgs(rawArgs);

  if (args.help || args.command === "help") {
    console.log(HELP);
    return;
  }

  const options = {
    model: args.model,
    device: args.device,
    threshold: args.threshold,
    cooldown: args.cooldown,
    debugScores: args.debugScores,
    noDownload: args.noDownload,
    audioFile: args.audioFile,
  };

  switch (args.command) {
    case "listen": {
      console.log(`Starting ${args.backend} wake word listener…`);
      const code = await runWorker(args.backend, "listen", options, (event) => {
        const verbose = event.type === "boot" || event.type === "score";
        handleEvent(event, verbose);
      });
      process.exit(code);
      break;
    }
    case "devices": {
      const code = await runWorker(args.backend, "devices", options, (event) => {
        handleEvent(event, true);
      });
      process.exit(code);
      break;
    }
    case "test-mic": {
      const code = await runWorker(
        "openwakeword",
        "test-mic",
        { device: args.device },
        (event) => handleEvent(event, true),
      );
      process.exit(code);
      break;
    }
    case "score-file": {
      if (!args.audioFile) {
        console.error("score-file requires a WAV path: bun run score-file <file.wav>");
        process.exit(1);
      }
      console.log(`Scoring ${args.audioFile} with ${args.backend}…`);
      const code = await runWorker(
        "openwakeword",
        "score-file",
        options,
        (event) => {
          const verbose =
            event.type === "score" ||
            event.type === "wake" ||
            event.type === "file_score_result" ||
            event.type === "ready";
          handleEvent(event, verbose);
        },
      );
      process.exit(code);
      break;
    }
    case "setup": {
      const code = await runWorker("openwakeword", "setup", {}, (event) => {
        handleEvent(event, true);
      });
      process.exit(code);
      break;
    }
    default:
      console.error(`Unknown command: ${args.command}\n`);
      console.log(HELP);
      process.exit(1);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
