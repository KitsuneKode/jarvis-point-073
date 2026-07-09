import type { DualResponse, RouteKind } from "../types/events.ts";

export function parseDualResponse(
  content: string,
  route: RouteKind,
): DualResponse {
  const trimmed = content.trim();
  const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed: unknown = JSON.parse(jsonMatch[0]);
      if (typeof parsed === "object" && parsed !== null) {
        const obj = parsed as Record<string, unknown>;
        const voice =
          typeof obj.voice_line === "string" ? obj.voice_line.trim() : "";
        const text =
          typeof obj.text_body === "string" ? obj.text_body.trim() : "";
        const followUp =
          typeof obj.follow_up === "boolean" ? obj.follow_up : true;
        if (voice || text) {
          return {
            voice_line: voice || text.slice(0, 120),
            text_body: text || voice,
            route_used: route,
            follow_up: followUp,
          };
        }
      }
    } catch {
      // fall through
    }
  }

  return splitPlainText(trimmed, route);
}

export function splitPlainText(content: string, route: RouteKind): DualResponse {
  const lines = content
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return {
      voice_line: "Got it.",
      text_body: "",
      route_used: route,
      follow_up: true,
    };
  }

  const first = lines[0] ?? "Got it.";
  const voice_line =
    first.length > 160 ? `${first.slice(0, 157).trimEnd()}…` : first;
  const text_body = lines.length > 1 ? lines.slice(1).join("\n") : first;

  return {
    voice_line,
    text_body,
    route_used: route,
    follow_up: true,
  };
}

export function estimateTurnCostUsd(args: {
  route: RouteKind;
  inputChars: number;
  outputChars: number;
  voiceChars: number;
}): number {
  // Rough ballpark for planning/metrics only — not billing accuracy.
  const llmRate =
    args.route === "fast"
      ? 0.0000003 // deepseek-ish
      : 0.000005; // gpt/claude-ish
  const ttsRate = 0.00002; // cartesia-ish per char
  const tokensApprox = (args.inputChars + args.outputChars) / 4;
  return tokensApprox * llmRate + args.voiceChars * ttsRate;
}
