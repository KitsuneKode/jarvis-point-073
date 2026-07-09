import type {
  DualResponse,
  RouteKind,
  TranscriptResult,
  WakeDetection,
} from "../types/events.ts";
import type { HarnessConfig } from "../config.ts";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface WakeProvider {
  readonly name: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  onWake(handler: (detection: WakeDetection) => void): void;
}

export interface SttProvider {
  readonly name: string;
  transcribe(audioPath: string): Promise<TranscriptResult>;
  captureUtterance?(opts: {
    maxSec: number;
    silenceMs: number;
    sampleRate: number;
  }): Promise<{ audioPath: string; durationMs: number }>;
}

export interface LlmProvider {
  readonly name: string;
  complete(args: {
    messages: ChatMessage[];
    model: string;
  }): Promise<DualResponse>;
}

export interface TtsProvider {
  readonly name: string;
  speak(text: string): Promise<{ durationMs: number }>;
  stop?(): Promise<void>;
}

export interface ProviderBundle {
  wake: WakeProvider;
  stt: SttProvider;
  fastLlm: LlmProvider;
  complexLlm: LlmProvider;
  tts: TtsProvider;
  ttsFallback?: TtsProvider;
}

export function pickLlm(
  bundle: ProviderBundle,
  route: RouteKind,
): LlmProvider {
  return route === "fast" ? bundle.fastLlm : bundle.complexLlm;
}

export type CreateProviders = (
  config: HarnessConfig,
) => Promise<ProviderBundle>;
