import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config.ts";
import { ConversationHarness } from "../src/harness/session.ts";
import {
  createMockProviders,
  MockTtsProvider,
  MockWakeProvider,
} from "../src/providers/mock.ts";
import type { HarnessEvent, SessionState } from "../src/types/events.ts";

describe("ConversationHarness dry-run", () => {
  test("runs wake → dual response → speaking → follow_up/idle", async () => {
    const config = await loadConfig();
    config.session.dryRun = true;
    config.session.followUpWindowMs = 50;
    config.wake.ackEnabled = false;

    const providers = await createMockProviders(config, {
      transcript: "What time is it",
      autoWakeMs: -1,
    });

    const states: SessionState[] = [];
    const events: HarnessEvent[] = [];

    const harness = new ConversationHarness(config, providers);
    harness.onEvent((e) => {
      events.push(e);
      if (e.type === "state" && e.state) states.push(e.state);
    });

    await harness.start();
    await harness.injectWake();

    // Wait for turn to complete
    await Bun.sleep(200);

    expect(events.some((e) => e.type === "wake")).toBe(true);
    expect(events.some((e) => e.type === "final_transcript")).toBe(true);
    expect(events.some((e) => e.type === "route")).toBe(true);
    expect(events.some((e) => e.type === "text")).toBe(true);
    expect(events.some((e) => e.type === "voice_start")).toBe(true);
    expect(events.some((e) => e.type === "metrics")).toBe(true);

    const textEvent = events.find((e) => e.type === "text");
    expect(textEvent?.voice_line).toBeTruthy();
    expect(textEvent?.text_body).toBeTruthy();

    expect(states).toContain("capturing");
    expect(states).toContain("thinking");
    expect(states).toContain("speaking");

    const tts = providers.tts as MockTtsProvider;
    expect(tts.spoken.length).toBeGreaterThan(0);

    await harness.stop();
  });

  test("routes complex transcript to complex mock llm", async () => {
    const config = await loadConfig();
    config.session.dryRun = true;
    config.wake.ackEnabled = false;
    config.session.followUpWindowMs = 20;

    const providers = await createMockProviders(config, {
      transcript: "Please think hard and implement a plan",
      autoWakeMs: -1,
    });

    const events: HarnessEvent[] = [];
    const harness = new ConversationHarness(config, providers);
    harness.onEvent((e) => events.push(e));

    await harness.start();
    await harness.injectWake();
    await Bun.sleep(200);

    const route = events.find((e) => e.type === "route");
    expect(route?.route).toBe("complex");

    const text = events.find((e) => e.type === "text");
    expect(text?.route).toBe("complex");
    expect(String(text?.voice_line)).toContain("hard");

    await harness.stop();
  });

  test("barge-in stops tts on new wake", async () => {
    const config = await loadConfig();
    config.session.dryRun = true;
    config.session.bargeInEnabled = true;
    config.wake.ackEnabled = false;
    config.session.followUpWindowMs = 20;

    const providers = await createMockProviders(config, { autoWakeMs: -1 });
    const wake = providers.wake as MockWakeProvider;
    const tts = providers.tts as MockTtsProvider;

    // Make speak hang so we can barge in
    tts.speak = async (text: string) => {
      tts.spoken.push(text);
      await Bun.sleep(300);
      return { durationMs: 300 };
    };

    const harness = new ConversationHarness(config, providers);
    await harness.start();

    const first = harness.injectWake();
    await Bun.sleep(30);
    wake.fire({ keyword: "hey_normie", score: 0.95 });
    await Bun.sleep(50);
    expect(tts.stopped).toBe(true);
    await first.catch(() => undefined);
    await harness.stop();
  });
});
