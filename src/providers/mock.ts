import type {
  DualResponse,
  TranscriptResult,
  WakeDetection,
} from "../types/events.ts";
import type { HarnessConfig } from "../config.ts";
import { dualResponseSchemaHint } from "../config.ts";
import type {
  ChatMessage,
  LlmProvider,
  ProviderBundle,
  SttProvider,
  TtsProvider,
  WakeProvider,
} from "./types.ts";

export class MockWakeProvider implements WakeProvider {
  readonly name = "mock-wake";
  private handler: ((d: WakeDetection) => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly autoFireMs = 50) {}

  async start(): Promise<void> {
    // autoFireMs < 0 disables automatic wake (tests / --inject-wake use fire()).
    if (this.autoFireMs < 0) return;
    this.timer = setTimeout(() => {
      this.handler?.({
        keyword: "hey_normie",
        score: 0.97,
        timestamp: Date.now() / 1000,
      });
    }, this.autoFireMs);
  }

  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  onWake(handler: (detection: WakeDetection) => void): void {
    this.handler = handler;
  }

  /** Test helper */
  fire(detection?: Partial<WakeDetection>): void {
    this.handler?.({
      keyword: detection?.keyword ?? "hey_normie",
      score: detection?.score ?? 0.9,
      timestamp: detection?.timestamp ?? Date.now() / 1000,
    });
  }
}

export class MockSttProvider implements SttProvider {
  readonly name = "mock-stt";

  constructor(
    private readonly transcript = "What time is it",
  ) {}

  async transcribe(_audioPath: string): Promise<TranscriptResult> {
    return {
      raw: this.transcript,
      cleaned: this.transcript,
      confidence: 0.92,
      language: "en",
    };
  }

  async captureUtterance(): Promise<{ audioPath: string; durationMs: number }> {
    return { audioPath: "/tmp/mock-utterance.wav", durationMs: 1200 };
  }
}

export class MockLlmProvider implements LlmProvider {
  readonly name: string;

  constructor(
    name: string,
    private readonly voiceLine: string,
    private readonly textBody: string,
  ) {
    this.name = name;
  }

  async complete(args: {
    messages: ChatMessage[];
    model: string;
  }): Promise<DualResponse> {
    const last = args.messages.at(-1)?.content ?? "";
    return {
      voice_line: this.voiceLine,
      text_body: `${this.textBody}\n\n(You said: ${last.slice(0, 80)})`,
      route_used: this.name.includes("fast") ? "fast" : "complex",
      follow_up: true,
    };
  }
}

export class MockTtsProvider implements TtsProvider {
  readonly name = "mock-tts";
  spoken: string[] = [];
  stopped = false;

  async speak(text: string): Promise<{ durationMs: number }> {
    this.spoken.push(text);
    this.stopped = false;
    await Bun.sleep(10);
    return { durationMs: 10 + text.length * 2 };
  }

  async stop(): Promise<void> {
    this.stopped = true;
  }
}

export async function createMockProviders(
  _config: HarnessConfig,
  opts?: { transcript?: string; autoWakeMs?: number },
): Promise<ProviderBundle> {
  return {
    wake: new MockWakeProvider(opts?.autoWakeMs ?? 50),
    stt: new MockSttProvider(opts?.transcript ?? "What time is it"),
    fastLlm: new MockLlmProvider(
      "mock-fast",
      "It's about now.",
      "Mock fast path detail.",
    ),
    complexLlm: new MockLlmProvider(
      "mock-complex",
      "Working on the hard part.",
      "Mock complex path detail with a plan.",
    ),
    tts: new MockTtsProvider(),
    ttsFallback: new MockTtsProvider(),
  };
}

export { dualResponseSchemaHint };
