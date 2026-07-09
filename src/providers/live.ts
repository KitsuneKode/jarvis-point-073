import type { HarnessConfig } from "../config.ts";
import { dualResponseSchemaHint } from "../config.ts";
import type {
  DualResponse,
  TranscriptResult,
  WakeDetection,
} from "../types/events.ts";
import { parseDualResponse } from "../response/dual.ts";
import { NdjsonWorker } from "../workers/ndjson.ts";
import type {
  ChatMessage,
  LlmProvider,
  ProviderBundle,
  SttProvider,
  TtsProvider,
  WakeProvider,
} from "./types.ts";

function resolvePython(): string {
  return process.env.PYTHON ?? process.env.UV_PYTHON ?? "uv";
}

function workerCommand(script: string, extraArgs: string[] = []): string[] {
  const python = resolvePython();
  if (python === "uv" || python.endsWith("/uv")) {
    return ["uv", "run", "python", script, ...extraArgs];
  }
  return [python, script, ...extraArgs];
}

export class LivekitWakeProvider implements WakeProvider {
  readonly name = "livekit-wake";
  private worker: NdjsonWorker | null = null;
  private handler: ((d: WakeDetection) => void) | null = null;

  constructor(private readonly config: HarnessConfig["wake"]) {}

  onWake(handler: (detection: WakeDetection) => void): void {
    this.handler = handler;
  }

  async start(): Promise<void> {
    this.worker = new NdjsonWorker(
      workerCommand(this.config.workerScript),
      {
        WAKE_MODEL: this.config.modelPath,
        WAKE_THRESHOLD: String(this.config.threshold),
        WAKE_DEBOUNCE: String(this.config.debounceSec),
      },
    );

    this.worker.onEvent((event) => {
      if (event.type === "wake" && this.handler) {
        this.handler({
          keyword: String(event.keyword ?? "hey_normie"),
          score: Number(event.score ?? 0),
          timestamp: Number(event.timestamp ?? Date.now() / 1000),
        });
      }
      if (event.type === "error") {
        console.error("[wake-worker]", event.message);
      }
    });

    this.worker.onStderr((chunk) => {
      process.stderr.write(chunk);
    });

    await this.worker.start();
  }

  async stop(): Promise<void> {
    await this.worker?.stop();
    this.worker = null;
  }
}

export class FasterWhisperSttProvider implements SttProvider {
  readonly name = "faster-whisper";

  constructor(private readonly config: HarnessConfig["stt"]) {}

  async captureUtterance(opts: {
    maxSec: number;
    silenceMs: number;
    sampleRate: number;
  }): Promise<{ audioPath: string; durationMs: number }> {
    const outPath = `/tmp/normie-utterance-${Date.now()}.wav`;
    const cmd = workerCommand(this.config.workerScript, [
      "capture",
      "--out",
      outPath,
      "--max-sec",
      String(opts.maxSec),
      "--silence-ms",
      String(opts.silenceMs),
      "--sample-rate",
      String(opts.sampleRate),
    ]);

    const proc = Bun.spawn(cmd, {
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });
    const stdout = await new Response(proc.stdout).text();
    const code = await proc.exited;
    if (code !== 0) {
      const err = await new Response(proc.stderr).text();
      throw new Error(`capture failed: ${err || stdout}`);
    }

    let durationMs = 0;
    for (const line of stdout.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const event = JSON.parse(trimmed) as {
          type?: string;
          duration_ms?: number;
          path?: string;
        };
        if (event.type === "capture_result") {
          durationMs = Number(event.duration_ms ?? 0);
          return {
            audioPath: String(event.path ?? outPath),
            durationMs,
          };
        }
      } catch {
        // ignore non-json
      }
    }
    return { audioPath: outPath, durationMs };
  }

  async transcribe(audioPath: string): Promise<TranscriptResult> {
    const cmd = workerCommand(this.config.workerScript, [
      "transcribe",
      "--audio",
      audioPath,
      "--model",
      this.config.modelSize,
    ]);
    const proc = Bun.spawn(cmd, {
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });
    const stdout = await new Response(proc.stdout).text();
    const code = await proc.exited;
    if (code !== 0) {
      const err = await new Response(proc.stderr).text();
      throw new Error(`transcribe failed: ${err || stdout}`);
    }

    for (const line of stdout.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const event = JSON.parse(trimmed) as {
          type?: string;
          raw?: string;
          cleaned?: string;
          confidence?: number;
          language?: string;
        };
        if (event.type === "transcript") {
          return {
            raw: String(event.raw ?? ""),
            cleaned: String(event.cleaned ?? event.raw ?? ""),
            confidence: Number(event.confidence ?? 0.8),
            language: String(event.language ?? "en"),
          };
        }
      } catch {
        // ignore
      }
    }
    throw new Error("no transcript event from stt worker");
  }
}

async function openAiCompatibleComplete(args: {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
}): Promise<string> {
  const res = await fetch(`${args.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${args.apiKey}`,
    },
    body: JSON.stringify({
      model: args.model,
      messages: args.messages,
      temperature: 0.4,
      response_format: { type: "json_object" },
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`LLM ${res.status}: ${body}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return data.choices?.[0]?.message?.content ?? "";
}

export class DeepSeekLlmProvider implements LlmProvider {
  readonly name = "deepseek";

  async complete(args: {
    messages: ChatMessage[];
    model: string;
  }): Promise<DualResponse> {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    if (!apiKey) throw new Error("DEEPSEEK_API_KEY not set");
    const content = await openAiCompatibleComplete({
      baseUrl: process.env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com",
      apiKey,
      model: args.model,
      messages: args.messages,
    });
    return parseDualResponse(content, "fast");
  }
}

export class OpenAiLlmProvider implements LlmProvider {
  readonly name = "openai";

  async complete(args: {
    messages: ChatMessage[];
    model: string;
  }): Promise<DualResponse> {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error("OPENAI_API_KEY not set");
    const content = await openAiCompatibleComplete({
      baseUrl: process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
      apiKey,
      model: args.model,
      messages: args.messages,
    });
    return parseDualResponse(content, "complex");
  }
}

export class AnthropicLlmProvider implements LlmProvider {
  readonly name = "anthropic";

  async complete(args: {
    messages: ChatMessage[];
    model: string;
  }): Promise<DualResponse> {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY not set");

    const system = args.messages.find((m) => m.role === "system")?.content ?? "";
    const rest = args.messages.filter((m) => m.role !== "system");

    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: args.model,
        max_tokens: 1024,
        system: `${system}\n\n${dualResponseSchemaHint()}`,
        messages: rest.map((m) => ({
          role: m.role === "assistant" ? "assistant" : "user",
          content: m.content,
        })),
      }),
    });
    if (!res.ok) {
      throw new Error(`Anthropic ${res.status}: ${await res.text()}`);
    }
    const data = (await res.json()) as {
      content?: Array<{ type: string; text?: string }>;
    };
    const text = data.content?.find((c) => c.type === "text")?.text ?? "";
    return parseDualResponse(text, "complex");
  }
}

export class CartesiaTtsProvider implements TtsProvider {
  readonly name = "cartesia";
  private playProc: ReturnType<typeof Bun.spawn> | null = null;

  constructor(private readonly config: HarnessConfig["tts"]) {}

  async speak(text: string): Promise<{ durationMs: number }> {
    const apiKey = process.env.CARTESIA_API_KEY;
    if (!apiKey) throw new Error("CARTESIA_API_KEY not set");

    const started = Date.now();
    const voiceId =
      process.env.CARTESIA_VOICE_ID ??
      (this.config.voiceId === "default"
        ? "a0e99841-438c-4a64-b679-ae501e7d6091"
        : this.config.voiceId);

    const res = await fetch("https://api.cartesia.ai/tts/bytes", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": apiKey,
        "Cartesia-Version": "2024-06-10",
      },
      body: JSON.stringify({
        model_id: process.env.CARTESIA_MODEL ?? this.config.model ?? "sonic-english",
        transcript: text,
        voice: {
          mode: "id",
          id: voiceId,
        },
        output_format: {
          container: "wav",
          encoding: "pcm_s16le",
          sample_rate: 22050,
        },
      }),
    });

    if (!res.ok) {
      throw new Error(`Cartesia ${res.status}: ${await res.text()}`);
    }

    const audio = Buffer.from(await res.arrayBuffer());
    const outPath = `/tmp/normie-tts-${Date.now()}.wav`;
    await Bun.write(outPath, audio);
    await this.playFile(outPath);
    return { durationMs: Date.now() - started };
  }

  async stop(): Promise<void> {
    if (this.playProc) {
      this.playProc.kill();
      this.playProc = null;
    }
  }

  private async playFile(path: string): Promise<void> {
    const cmd = workerCommand(this.config.workerScript, ["play", "--file", path]);
    this.playProc = Bun.spawn(cmd, { stdout: "ignore", stderr: "pipe" });
    const code = await this.playProc.exited;
    this.playProc = null;
    if (code !== 0) {
      // Fallback to ffplay / aplay if worker fails
      const fallback = Bun.spawn(
        ["ffplay", "-nodisp", "-autoexit", "-loglevel", "quiet", path],
        { stdout: "ignore", stderr: "ignore" },
      );
      await fallback.exited;
    }
  }
}

export class OpenAiTtsProvider implements TtsProvider {
  readonly name = "openai-tts";
  private playProc: ReturnType<typeof Bun.spawn> | null = null;

  constructor(private readonly config: HarnessConfig["tts"]) {}

  async speak(text: string): Promise<{ durationMs: number }> {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error("OPENAI_API_KEY not set");
    const started = Date.now();
    const res = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: process.env.OPENAI_TTS_MODEL ?? "gpt-4o-mini-tts",
        voice: process.env.OPENAI_TTS_VOICE ?? "alloy",
        input: text,
        format: "wav",
      }),
    });
    if (!res.ok) {
      throw new Error(`OpenAI TTS ${res.status}: ${await res.text()}`);
    }
    const audio = Buffer.from(await res.arrayBuffer());
    const outPath = `/tmp/normie-tts-openai-${Date.now()}.wav`;
    await Bun.write(outPath, audio);
    const cmd = workerCommand(this.config.workerScript, ["play", "--file", outPath]);
    this.playProc = Bun.spawn(cmd, { stdout: "ignore", stderr: "pipe" });
    await this.playProc.exited;
    this.playProc = null;
    return { durationMs: Date.now() - started };
  }

  async stop(): Promise<void> {
    this.playProc?.kill();
    this.playProc = null;
  }
}

function createComplexLlm(config: HarnessConfig): LlmProvider {
  const provider = (
    process.env.COMPLEX_LLM_PROVIDER ?? config.llm.complexProvider
  ).toLowerCase();
  if (provider === "anthropic" || provider === "claude") {
    return new AnthropicLlmProvider();
  }
  return new OpenAiLlmProvider();
}

export async function createLiveProviders(
  config: HarnessConfig,
): Promise<ProviderBundle> {
  return {
    wake: new LivekitWakeProvider(config.wake),
    stt: new FasterWhisperSttProvider(config.stt),
    fastLlm: new DeepSeekLlmProvider(),
    complexLlm: createComplexLlm(config),
    tts: new CartesiaTtsProvider(config.tts),
    ttsFallback: new OpenAiTtsProvider(config.tts),
  };
}
