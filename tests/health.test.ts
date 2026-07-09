import { describe, expect, test } from "bun:test";
import { checkProviderHealth } from "../src/providers/health.ts";
import { loadConfig } from "../src/config.ts";

describe("provider health", () => {
  test("reports wake model and key status", async () => {
    const config = await loadConfig();
    const results = await checkProviderHealth(config);
    expect(results.some((r) => r.name === "wake-model")).toBe(true);
    expect(results.some((r) => r.name === "deepseek")).toBe(true);
    expect(results.some((r) => r.name === "cartesia")).toBe(true);
  });
});
