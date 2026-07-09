import type { DualResponse, RouteKind } from "../types/events.ts";

export interface HarnessConfig {
  wake: {
    provider: string;
    modelPath: string;
    threshold: number;
    debounceSec: number;
    workerScript: string;
    ackEnabled: boolean;
    ackPhrase: string;
  };
  stt: {
    provider: string;
    modelSize: string;
    workerScript: string;
    maxUtteranceSec: number;
    silenceMs: number;
    sampleRate: number;
  };
  postprocess: {
    enableRules: boolean;
    enableLlmPolish: boolean;
    vocabulary: Record<string, string>;
  };
  router: {
    defaultRoute: RouteKind;
    complexKeywords: string[];
    fastMaxChars: number;
  };
  llm: {
    fastProvider: string;
    fastModel: string;
    complexProvider: string;
    complexModel: string;
    systemPersona: string;
    maxHistoryTurns: number;
  };
  tts: {
    provider: string;
    fallbackProvider: string;
    voiceId: string;
    model: string;
    workerScript: string;
  };
  session: {
    followUpWindowMs: number;
    bargeInEnabled: boolean;
    dryRun: boolean;
  };
  metrics: {
    enabled: boolean;
    estimateUsdPerTurn: boolean;
  };
}

const DEFAULT_CONFIG: HarnessConfig = {
  wake: {
    provider: "livekit",
    modelPath: "models/livekit/hey_normie.onnx",
    threshold: 0.5,
    debounceSec: 2.0,
    workerScript: "workers/wakeword-livekit.py",
    ackEnabled: true,
    ackPhrase: "Yeah?",
  },
  stt: {
    provider: "faster-whisper",
    modelSize: "base",
    workerScript: "workers/stt-whisper.py",
    maxUtteranceSec: 12,
    silenceMs: 900,
    sampleRate: 16000,
  },
  postprocess: {
    enableRules: true,
    enableLlmPolish: false,
    vocabulary: {
      normy: "normie",
      "hey normy": "hey normie",
      norman: "normie",
    },
  },
  router: {
    defaultRoute: "fast",
    complexKeywords: [
      "think hard",
      "use the big model",
      "complex",
      "plan",
      "research",
      "debug",
      "architect",
      "refactor",
      "write code",
      "implement",
    ],
    fastMaxChars: 120,
  },
  llm: {
    fastProvider: "deepseek",
    fastModel: "deepseek-chat",
    complexProvider: "openai",
    complexModel: "gpt-4.1",
    systemPersona:
      "You are Normie, a calm local desktop voice assistant. Prefer short spoken acknowledgments and put detail in text.",
    maxHistoryTurns: 8,
  },
  tts: {
    provider: "cartesia",
    fallbackProvider: "openai",
    voiceId: "default",
    model: "sonic",
    workerScript: "workers/tts-play.py",
  },
  session: {
    followUpWindowMs: 6000,
    bargeInEnabled: true,
    dryRun: false,
  },
  metrics: {
    enabled: true,
    estimateUsdPerTurn: true,
  },
};

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function mergeDeep(
  base: HarnessConfig,
  override: Record<string, unknown>,
): HarnessConfig {
  const next = structuredClone(base);
  for (const [section, value] of Object.entries(override)) {
    if (!(section in next)) continue;
    const sectionKey = section as keyof HarnessConfig;
    const current = asRecord(next[sectionKey]);
    const incoming = asRecord(value);
    next[sectionKey] = { ...current, ...incoming } as never;
  }
  return next;
}

export async function loadConfig(
  path = "config/harness.json",
): Promise<HarnessConfig> {
  const file = Bun.file(path);
  if (!(await file.exists())) {
    return structuredClone(DEFAULT_CONFIG);
  }
  const parsed = asRecord(await file.json());
  const merged = mergeDeep(DEFAULT_CONFIG, parsed);

  if (process.env.HARNESS_DRY_RUN === "1") {
    merged.session.dryRun = true;
  }
  if (process.env.WAKE_MODEL) {
    merged.wake.modelPath = process.env.WAKE_MODEL;
  }
  if (process.env.WAKE_THRESHOLD) {
    merged.wake.threshold = Number(process.env.WAKE_THRESHOLD);
  }
  if (process.env.WAKE_DEBOUNCE) {
    merged.wake.debounceSec = Number(process.env.WAKE_DEBOUNCE);
  }
  if (process.env.FOLLOW_UP_MS) {
    merged.session.followUpWindowMs = Number(process.env.FOLLOW_UP_MS);
  }

  return merged;
}

export function dualResponseSchemaHint(): string {
  return [
    "Respond ONLY with JSON matching:",
    '{"voice_line":"short natural spoken line","text_body":"detailed text","follow_up":true|false}',
    "voice_line: 1-2 short sentences max. Never dump lists/code into voice_line.",
    "text_body: explanations, lists, code, plans.",
  ].join("\n");
}

export type { DualResponse };
