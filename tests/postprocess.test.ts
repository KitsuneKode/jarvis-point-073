import { describe, expect, test } from "bun:test";
import { normalizeTranscript } from "../src/response/postprocess.ts";
import { parseDualResponse, splitPlainText } from "../src/response/dual.ts";

describe("normalizeTranscript", () => {
  test("applies vocabulary and punctuation", () => {
    const result = normalizeTranscript("hey normy what time is it", {
      enableRules: true,
      enableLlmPolish: false,
      vocabulary: { "hey normy": "hey normie", normy: "normie" },
    });
    expect(result.cleaned.toLowerCase()).toContain("hey normie");
    expect(result.cleaned.endsWith(".")).toBe(true);
  });

  test("strips fillers", () => {
    const result = normalizeTranscript("um what is uh the time", {
      enableRules: true,
      enableLlmPolish: false,
      vocabulary: {},
    });
    expect(result.cleaned.toLowerCase()).not.toContain("um");
    expect(result.cleaned.toLowerCase()).not.toContain("uh");
  });
});

describe("parseDualResponse", () => {
  test("parses json payload", () => {
    const dual = parseDualResponse(
      '{"voice_line":"On it.","text_body":"Details here.","follow_up":false}',
      "fast",
    );
    expect(dual.voice_line).toBe("On it.");
    expect(dual.text_body).toBe("Details here.");
    expect(dual.follow_up).toBe(false);
    expect(dual.route_used).toBe("fast");
  });

  test("falls back to plain text split", () => {
    const dual = splitPlainText("Short voice.\nLonger detail line.", "complex");
    expect(dual.voice_line).toBe("Short voice.");
    expect(dual.text_body).toContain("Longer detail");
    expect(dual.route_used).toBe("complex");
  });
});
