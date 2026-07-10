import { describe, expect, test } from "bun:test";
import {
  buildWorkerArgs,
  formatEvent,
  parseWorkerEvent,
  workerScript,
} from "./src/worker.ts";

describe("parseWorkerEvent", () => {
  test("parses wake events", () => {
    const event = parseWorkerEvent(
      '{"type":"wake","keyword":"hey_livekit","score":0.91}',
    );
    expect(event).toEqual({
      type: "wake",
      keyword: "hey_livekit",
      score: 0.91,
    });
  });

  test("ignores non-json lines", () => {
    expect(parseWorkerEvent("not json")).toBeNull();
  });
});

describe("buildWorkerArgs", () => {
  test("builds listen args for openwakeword", () => {
    const args = buildWorkerArgs("openwakeword", "listen", {
      model: "models/livekit/hey_livekit.onnx",
      threshold: "0.5",
      debugScores: true,
    });

    expect(args.at(-1)).toBe("--debug-scores");
    expect(args).toContain("--model");
    expect(args).toContain("models/livekit/hey_livekit.onnx");
    expect(args).toContain(workerScript("openwakeword"));
  });

  test("builds setup args", () => {
    const args = buildWorkerArgs("openwakeword", "setup");
    expect(args).toContain("--setup");
  });
});

describe("formatEvent", () => {
  test("formats wake detections", () => {
    const text = formatEvent({
      type: "wake",
      keyword: "hey_livekit",
      score: 0.812,
    });
    expect(text).toContain("hey_livekit");
    expect(text).toContain("0.812");
  });

  test("formats device lists", () => {
    const text = formatEvent({
      type: "devices",
      inputs: [{ id: 0, name: "USB Mic", max_input_channels: 1, default_samplerate: 48000, is_default: true }],
    });
    expect(text).toContain("USB Mic");
    expect(text).toContain("(default)");
  });

  test("formats empty device lists", () => {
    const text = formatEvent({ type: "devices", inputs: [] });
    expect(text).toContain("none found");
  });
});
