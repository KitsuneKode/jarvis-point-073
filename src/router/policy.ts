import type { RouteKind } from "../types/events.ts";
import type { HarnessConfig } from "../config.ts";

export interface RouteDecision {
  route: RouteKind;
  reason: string;
}

export function decideRoute(
  cleaned: string,
  config: HarnessConfig["router"],
): RouteDecision {
  const text = cleaned.trim();
  const lower = text.toLowerCase();

  for (const keyword of config.complexKeywords) {
    if (lower.includes(keyword.toLowerCase())) {
      return { route: "complex", reason: `keyword:${keyword}` };
    }
  }

  if (text.length > config.fastMaxChars) {
    return { route: "complex", reason: "length" };
  }

  // Multi-clause / planning cues
  const complexCues = [
    /\bstep by step\b/i,
    /\bmulti[- ]?step\b/i,
    /\bcompare\b/i,
    /\banalyz[e]\b/i,
    /\bdesign\b/i,
  ];
  for (const cue of complexCues) {
    if (cue.test(text)) {
      return { route: "complex", reason: `cue:${cue.source}` };
    }
  }

  return { route: config.defaultRoute, reason: "default" };
}
