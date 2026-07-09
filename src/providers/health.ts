import type { HarnessConfig } from "../config.ts";

export interface ProviderHealth {
  name: string;
  ok: boolean;
  detail: string;
}

export async function checkProviderHealth(
  config: HarnessConfig,
): Promise<ProviderHealth[]> {
  const results: ProviderHealth[] = [];

  const primaryExists = await Bun.file(config.wake.modelPath).exists();
  const fallbackExists = await Bun.file(
    "models/livekit/hey_livekit.onnx",
  ).exists();
  results.push({
    name: "wake-model",
    ok: primaryExists || fallbackExists,
    detail: primaryExists
      ? config.wake.modelPath
      : fallbackExists
        ? `${config.wake.modelPath} missing; fallback hey_livekit.onnx`
        : `${config.wake.modelPath} missing (train with ./scripts/train-hey-normie.sh)`,
  });

  results.push({
    name: "deepseek",
    ok: Boolean(process.env.DEEPSEEK_API_KEY),
    detail: process.env.DEEPSEEK_API_KEY ? "key set" : "DEEPSEEK_API_KEY missing",
  });

  const complex =
    (process.env.COMPLEX_LLM_PROVIDER ?? config.llm.complexProvider).toLowerCase();
  if (complex === "anthropic" || complex === "claude") {
    results.push({
      name: "anthropic",
      ok: Boolean(process.env.ANTHROPIC_API_KEY),
      detail: process.env.ANTHROPIC_API_KEY
        ? "key set"
        : "ANTHROPIC_API_KEY missing",
    });
  } else {
    results.push({
      name: "openai",
      ok: Boolean(process.env.OPENAI_API_KEY),
      detail: process.env.OPENAI_API_KEY ? "key set" : "OPENAI_API_KEY missing",
    });
  }

  results.push({
    name: "cartesia",
    ok: Boolean(process.env.CARTESIA_API_KEY),
    detail: process.env.CARTESIA_API_KEY
      ? "key set"
      : "CARTESIA_API_KEY missing (OpenAI TTS fallback if OPENAI_API_KEY set)",
  });

  return results;
}

export function printHealth(results: ProviderHealth[]): void {
  for (const r of results) {
    console.error(`[health] ${r.ok ? "ok" : "missing"} ${r.name}: ${r.detail}`);
  }
}
