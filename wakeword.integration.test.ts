import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  buildWorkerArgs,
  formatEvent,
  parseWorkerEvent,
  runWorker,
  type WorkerEvent,
} from "./src/worker.ts";

const ROOT = import.meta.dir;
const POSITIVE = join(ROOT, "testdata", "hey_livekit_16k.wav");
const NEGATIVE = join(ROOT, "testdata", "hello_world_16k.wav");
const MODEL = join(ROOT, "models", "livekit", "hey_livekit.onnx");

function collectEvents(events: WorkerEvent[]): {
  wakes: WorkerEvent[];
  result: Extract<WorkerEvent, { type: "file_score_result" }> | null;
  errors: WorkerEvent[];
} {
  return {
    wakes: events.filter((e) => e.type === "wake"),
    result:
      (events.find((e) => e.type === "file_score_result") as
        | Extract<WorkerEvent, { type: "file_score_result" }>
        | undefined) ?? null,
    errors: events.filter((e) => e.type === "error"),
  };
}

describe("score-file CLI wiring", () => {
  test("builds score-file worker args", () => {
    const args = buildWorkerArgs("openwakeword", "score-file", {
      audioFile: "testdata/hey_livekit_16k.wav",
      model: "models/livekit/hey_livekit.onnx",
      threshold: "0.55",
      noDownload: true,
    });
    expect(args).toContain("--audio-file");
    expect(args).toContain("testdata/hey_livekit_16k.wav");
    expect(args).toContain("--no-download");
  });

  test("formats file_score_result", () => {
    const text = formatEvent({
      type: "file_score_result",
      audio_file: "x.wav",
      keyword: "hey_livekit",
      max_score: 0.91,
      wake_events: 1,
      threshold: 0.55,
      detected: true,
    });
    expect(text).toContain("DETECTED");
    expect(text).toContain("0.910");
  });
});

describe("offline wakeword detection", () => {
  test("fixtures and model exist", () => {
    expect(existsSync(POSITIVE)).toBe(true);
    expect(existsSync(NEGATIVE)).toBe(true);
    expect(existsSync(MODEL)).toBe(true);
  });

  test(
    "detects hey livekit on positive WAV",
    async () => {
      const events: WorkerEvent[] = [];
      const code = await runWorker(
        "openwakeword",
        "score-file",
        {
          audioFile: POSITIVE,
          model: MODEL,
          threshold: "0.55",
          noDownload: true,
        },
        (event) => events.push(event),
      );

      expect(code).toBe(0);
      const { wakes, result, errors } = collectEvents(events);
      expect(errors).toEqual([]);
      expect(result).not.toBeNull();
      expect(result!.detected).toBe(true);
      expect(result!.max_score).toBeGreaterThan(0.7);
      expect(result!.wake_events).toBeGreaterThanOrEqual(1);
      expect(wakes.length).toBeGreaterThanOrEqual(1);
      expect(parseWorkerEvent(JSON.stringify(result))).not.toBeNull();
    },
    { timeout: 60_000 },
  );

  test(
    "rejects hello world negative WAV",
    async () => {
      const events: WorkerEvent[] = [];
      const code = await runWorker(
        "openwakeword",
        "score-file",
        {
          audioFile: NEGATIVE,
          model: MODEL,
          threshold: "0.55",
          noDownload: true,
        },
        (event) => events.push(event),
      );

      expect(code).toBe(0);
      const { wakes, result, errors } = collectEvents(events);
      expect(errors).toEqual([]);
      expect(result).not.toBeNull();
      expect(result!.detected).toBe(false);
      expect(result!.max_score).toBeLessThan(0.2);
      expect(result!.wake_events).toBe(0);
      expect(wakes.length).toBe(0);
    },
    { timeout: 60_000 },
  );

  test(
    "listen fails cleanly without a microphone",
    async () => {
      const events: WorkerEvent[] = [];
      const code = await runWorker(
        "openwakeword",
        "listen",
        { noDownload: true, model: MODEL },
        (event) => events.push(event),
      );
      expect(code).not.toBe(0);
      const errors = events.filter((e) => e.type === "error");
      expect(errors.length).toBeGreaterThanOrEqual(1);
      expect(String(errors[0]?.message ?? "")).toMatch(/microphone|input/i);
    },
    { timeout: 30_000 },
  );
});
