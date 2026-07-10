import { existsSync } from "node:fs";
import { join } from "node:path";

export type Backend = "openwakeword" | "livekit";

export type WorkerEvent =
  | { type: "boot"; [key: string]: unknown }
  | { type: "ready"; keyword?: string; model?: string; mode?: string }
  | { type: "wake"; keyword: string; score: number; timestamp?: number }
  | { type: "score"; keyword: string; score: number }
  | { type: "devices"; inputs: DeviceInfo[]; default_input?: number | null }
  | { type: "mic_test_start"; [key: string]: unknown }
  | { type: "mic_test_result"; rms: number; peak: number; meaning: string }
  | {
      type: "file_score_result";
      audio_file: string;
      keyword: string;
      max_score: number;
      wake_events: number;
      threshold: number;
      detected: boolean;
      duration_sec?: number;
      max_scores?: Record<string, number>;
    }
  | { type: "setup_start" | "setup_done" | "stopped" | "model_download_check" }
  | { type: "score_keys"; keys: string[] }
  | { type: "warning" | "error"; message: string; hint?: string; [key: string]: unknown };

export type DeviceInfo = {
  id: number;
  name: string;
  max_input_channels: number;
  default_samplerate: number;
  is_default?: boolean;
};

export type ListenOptions = {
  backend?: Backend;
  model?: string;
  device?: string;
  threshold?: string;
  cooldown?: string;
  debugScores?: boolean;
  noDownload?: boolean;
  audioFile?: string;
  extraArgs?: string[];
};

const ROOT = join(import.meta.dir, "..");

export function workerScript(backend: Backend): string {
  return backend === "livekit"
    ? join(ROOT, "workers", "wakeword-livekit.py")
    : join(ROOT, "workers", "wakeword.py");
}

export function pythonCommand(): string[] {
  const uv = Bun.which("uv");
  if (uv) {
    return [uv, "run", "python"];
  }

  const venvPython = join(ROOT, ".venv", "bin", "python");
  if (existsSync(venvPython)) {
    return [venvPython];
  }

  const python = Bun.which("python3") ?? Bun.which("python");
  if (!python) {
    throw new Error(
      "Python not found. Install uv (https://docs.astral.sh/uv/) and run `uv sync`.",
    );
  }

  return [python];
}

export function buildWorkerArgs(
  backend: Backend,
  command: "listen" | "devices" | "test-mic" | "setup" | "score-file",
  options: ListenOptions = {},
): string[] {
  const script = workerScript(backend);
  const args = [...pythonCommand(), script];

  if (command === "devices") {
    args.push("--list-devices");
    return args;
  }

  if (command === "setup") {
    if (backend !== "openwakeword") {
      throw new Error("Setup is only supported for the openwakeword backend.");
    }
    args.push("--setup");
    return args;
  }

  if (command === "test-mic") {
    args.push("--test-mic");
    if (options.device) args.push("--device", options.device);
    return args;
  }

  if (command === "score-file") {
    if (backend !== "openwakeword") {
      throw new Error("score-file is only supported for the openwakeword backend.");
    }
    if (!options.audioFile) {
      throw new Error("score-file requires --audio-file <path.wav>");
    }
    args.push("--audio-file", options.audioFile);
    if (options.model) args.push("--model", options.model);
    if (options.threshold) args.push("--threshold", options.threshold);
    if (options.cooldown) args.push("--cooldown", options.cooldown);
    if (options.debugScores) args.push("--debug-scores");
    if (options.noDownload) args.push("--no-download");
    if (options.extraArgs) args.push(...options.extraArgs);
    return args;
  }

  if (options.model) args.push("--model", options.model);
  if (options.device) args.push("--device", options.device);
  if (options.threshold) args.push("--threshold", options.threshold);
  if (options.cooldown) args.push("--cooldown", options.cooldown);
  if (options.debugScores) args.push("--debug-scores");
  if (options.noDownload) args.push("--no-download");
  if (options.extraArgs) args.push(...options.extraArgs);

  if (backend === "livekit" && options.cooldown) {
    args.push("--debounce", options.cooldown);
  }

  return args;
}

export function parseWorkerEvent(line: string): WorkerEvent | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "type" in parsed &&
      typeof (parsed as { type: unknown }).type === "string"
    ) {
      return parsed as WorkerEvent;
    }
  } catch {
    return null;
  }

  return null;
}

export async function runWorker(
  backend: Backend,
  command: "listen" | "devices" | "test-mic" | "setup" | "score-file",
  options: ListenOptions = {},
  onEvent?: (event: WorkerEvent) => void,
): Promise<number> {
  const args = buildWorkerArgs(backend, command, options);
  const proc = Bun.spawn(args, {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "inherit",
    env: { ...process.env },
  });

  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      const event = parseWorkerEvent(line);
      if (event) {
        onEvent?.(event);
      } else if (line.trim()) {
        console.log(line);
      }
    }
  }

  if (buffer.trim()) {
    const event = parseWorkerEvent(buffer);
    if (event) onEvent?.(event);
    else console.log(buffer);
  }

  return proc.exited;
}

export function formatEvent(event: WorkerEvent): string {
  switch (event.type) {
    case "ready":
      if (event.mode === "audio_file") {
        return `Scoring file for "${event.keyword ?? event.model ?? "wake word"}"…`;
      }
      return `Listening for "${event.keyword ?? event.model ?? "wake word"}"…`;
    case "wake":
      return `Wake detected: ${event.keyword} (score ${event.score.toFixed(3)})`;
    case "score":
      return `  ${event.keyword}: ${event.score.toFixed(3)}`;
    case "warning":
      return `Warning: ${event.message}`;
    case "error":
      return `Error: ${event.message}${event.hint ? ` (${event.hint})` : ""}`;
    case "setup_start":
      return "Downloading openWakeWord support models…";
    case "setup_done":
      return "Setup complete.";
    case "model_download_check":
      return "";
    case "score_keys":
      return "";
    case "stopped":
      return "Stopped.";
    case "boot":
      return "";
    case "devices": {
      if (!event.inputs.length) {
        return "Input devices:\n  (none found — connect a microphone and retry)";
      }
      const lines = ["Input devices:"];
      for (const dev of event.inputs) {
        const marker = dev.is_default ? " (default)" : "";
        lines.push(`  [${dev.id}] ${dev.name}${marker}`);
      }
      return lines.join("\n");
    }
    case "mic_test_result": {
      const label =
        event.meaning === "good_input"
          ? "looks good"
          : event.meaning === "weak_input"
            ? "weak — speak louder or move closer"
            : "very low — check mic selection";
      return `Mic test: peak=${event.peak.toFixed(0)}, rms=${event.rms.toFixed(1)} (${label})`;
    }
    case "file_score_result": {
      const verdict = event.detected ? "DETECTED" : "no detection";
      return (
        `File score: ${event.keyword} max=${event.max_score.toFixed(3)} ` +
        `(threshold ${event.threshold}, wake_events=${event.wake_events}) → ${verdict}`
      );
    }
    default:
      return JSON.stringify(event);
  }
}
