import { describe, expect, test } from "bun:test";
import { parseNdjsonLine } from "../src/workers/ndjson.ts";

describe("parseNdjsonLine", () => {
  test("parses wake event", () => {
    const event = parseNdjsonLine(
      '{"type":"wake","keyword":"hey_normie","score":0.91}',
    );
    expect(event?.type).toBe("wake");
    expect(event?.keyword).toBe("hey_normie");
    expect(event?.score).toBe(0.91);
  });

  test("returns null for empty / invalid", () => {
    expect(parseNdjsonLine("")).toBeNull();
    expect(parseNdjsonLine("not-json")).toBeNull();
    expect(parseNdjsonLine('{"foo":1}')).toBeNull();
  });
});
