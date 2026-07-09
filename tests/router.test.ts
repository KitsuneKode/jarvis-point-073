import { describe, expect, test } from "bun:test";
import { decideRoute } from "../src/router/policy.ts";
import type { HarnessConfig } from "../src/config.ts";

const router: HarnessConfig["router"] = {
  defaultRoute: "fast",
  complexKeywords: ["think hard", "use the big model", "implement", "plan"],
  fastMaxChars: 120,
};

describe("decideRoute", () => {
  test("defaults to fast for short questions", () => {
    const d = decideRoute("What time is it?", router);
    expect(d.route).toBe("fast");
  });

  test("routes on complex keyword", () => {
    const d = decideRoute("Please think hard about this bug", router);
    expect(d.route).toBe("complex");
    expect(d.reason).toContain("keyword");
  });

  test("routes on length", () => {
    const long = "a".repeat(200);
    const d = decideRoute(long, router);
    expect(d.route).toBe("complex");
    expect(d.reason).toBe("length");
  });

  test("routes on design cue", () => {
    const d = decideRoute("Design a system for caching", router);
    expect(d.route).toBe("complex");
  });
});
