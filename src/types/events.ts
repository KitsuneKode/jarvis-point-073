export type HarnessEventType =
  | "boot"
  | "ready"
  | "wake"
  | "partial_transcript"
  | "final_transcript"
  | "route"
  | "llm_delta"
  | "voice_start"
  | "voice_end"
  | "text"
  | "metrics"
  | "error"
  | "stopped"
  | "state"
  | "ack"
  | "capture_start"
  | "capture_end";

export type SessionState =
  | "idle"
  | "listening"
  | "capturing"
  | "transcribing"
  | "thinking"
  | "speaking"
  | "follow_up"
  | "error";

export type RouteKind = "fast" | "complex";

export interface DualResponse {
  voice_line: string;
  text_body: string;
  route_used: RouteKind;
  follow_up: boolean;
}

export interface TranscriptResult {
  raw: string;
  cleaned: string;
  confidence: number;
  language: string;
}

export interface WakeDetection {
  keyword: string;
  score: number;
  timestamp: number;
}

export interface TurnMetrics {
  wakeToFirstAudioMs?: number;
  sttMs?: number;
  llmMs?: number;
  ttsMs?: number;
  route: RouteKind;
  estimatedUsd?: number;
}

export interface HarnessEvent {
  type: HarnessEventType;
  ts?: number;
  message?: string;
  keyword?: string;
  score?: number;
  timestamp?: number;
  model?: string;
  threshold?: number;
  debounce?: number;
  state?: SessionState;
  raw?: string;
  cleaned?: string;
  confidence?: number;
  language?: string;
  route?: RouteKind;
  reason?: string;
  delta?: string;
  text?: string;
  voice_line?: string;
  text_body?: string;
  follow_up?: boolean;
  metrics?: TurnMetrics;
  traceback?: string;
  [key: string]: unknown;
}
