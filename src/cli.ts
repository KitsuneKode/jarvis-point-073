#!/usr/bin/env bun
import { loadConfig } from "./config.ts";
import { ConversationHarness } from "./harness/session.ts";
import { createMockProviders } from "./providers/mock.ts";
import { createLiveProviders } from "./providers/live.ts";
import {
  checkProviderHealth,
  printHealth,
} from "./providers/health.ts";
import type { HarnessEvent } from "./types/events.ts";

function printEvent(event: HarnessEvent): void {
  const { type, ts: _ts, ...rest } = event;
  const payload = Object.keys(rest).length ? ` ${JSON.stringify(rest)}` : "";
  console.log(`[${type}]${payload}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun =
    args.includes("--dry-run") || process.env.HARNESS_DRY_RUN === "1";
  const once = args.includes("--once");
  const inject = args.includes("--inject-wake");
  const healthOnly = args.includes("--health");

  const config = await loadConfig();
  if (dryRun) config.session.dryRun = true;

  if (healthOnly) {
    printHealth(await checkProviderHealth(config));
    return;
  }

  if (!dryRun) {
    printHealth(await checkProviderHealth(config));
  }

  const providers = config.session.dryRun
    ? await createMockProviders(config, {
        transcript: "What time is it",
        // Disable auto-wake when we will inject; otherwise fire once after 200ms.
        autoWakeMs: once || inject ? -1 : 200,
      })
    : await createLiveProviders(config);

  const harness = new ConversationHarness(config, providers);
  harness.onEvent(printEvent);

  const shutdown = async () => {
    await harness.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await harness.start();

  if (inject || (dryRun && once)) {
    await harness.injectWake();
    // Give the turn time to finish in dry-run
    await Bun.sleep(dryRun ? 500 : 30_000);
    await harness.stop();
    return;
  }

  if (dryRun && !once) {
    // Auto-fire one wake from mock provider, then exit after turn
    await Bun.sleep(800);
    await harness.stop();
    return;
  }

  console.error("Normie harness running. Say 'hey normie' or Ctrl+C to stop.");
  await new Promise(() => {
    /* run until signal */
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
