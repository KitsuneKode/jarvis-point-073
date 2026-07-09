import type { TranscriptResult } from "../types/events.ts";
import type { HarnessConfig } from "../config.ts";

const FILLER = /\b(um+|uh+|erm+|like,?|you know,?)\b/gi;

export function normalizeTranscript(
  raw: string,
  config: HarnessConfig["postprocess"],
): TranscriptResult {
  let cleaned = raw.trim().replace(/\s+/g, " ");

  if (config.enableRules) {
    cleaned = cleaned.replace(FILLER, " ").replace(/\s+/g, " ").trim();

    // Apply vocabulary replacements (longer keys first)
    const entries = Object.entries(config.vocabulary).sort(
      (a, b) => b[0].length - a[0].length,
    );
    for (const [from, to] of entries) {
      const re = new RegExp(`\\b${escapeRegExp(from)}\\b`, "gi");
      cleaned = cleaned.replace(re, to);
    }

    // Sentence case first char if all-lower-ish
    if (cleaned.length > 0 && cleaned === cleaned.toLowerCase()) {
      cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    }

    // Ensure terminal punctuation for short commands
    if (cleaned.length > 0 && !/[.!?]$/.test(cleaned)) {
      cleaned = `${cleaned}.`;
    }
  }

  return {
    raw,
    cleaned,
    confidence: estimateConfidence(raw, cleaned),
    language: "en",
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function estimateConfidence(raw: string, cleaned: string): number {
  if (!raw.trim()) return 0;
  const ratio = cleaned.length / Math.max(raw.length, 1);
  if (ratio < 0.4) return 0.4;
  if (ratio > 1.4) return 0.55;
  return 0.85;
}
