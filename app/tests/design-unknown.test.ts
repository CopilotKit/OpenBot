/**
 * The one rule for which design to draw (lib/deployment/design-unknown.ts): only the server's "no",
 * or a "no" this browser kept, draws today's design. Not knowing yet, and a read that failed, never
 * does. Found on staging on 1 Jan 2027: build 305 drew today's frame while every answer was slow,
 * and build 311 drew the whole of today's design after the deployment read answered 503.
 */
import { describe, expect, test } from "bun:test";
import { ClientError } from "@/lib/client";
import {
  DESIGN_UNKNOWN_SAID,
  DesignUnknownError,
  designAnswered,
  designAskAgainMs,
  designOf,
} from "@/lib/deployment/design-unknown";
import { askAgainAfterMs, unavailableSaid } from "@/lib/load-failure";

describe("which design to draw", () => {
  test("the server's answer, then the kept one, and only a real no is today's design", () => {
    expect(
      designOf({ answer: true, kept: false, asked: true, failed: false }),
    ).toBe(true);
    expect(
      designOf({ answer: false, kept: true, asked: true, failed: false }),
    ).toBe(false);
    expect(designOf({ kept: true, asked: true, failed: true })).toBe(true);
    expect(designOf({ kept: false, asked: true, failed: false })).toBe(false);
    expect(designOf({ asked: true, failed: false })).toBe("waiting");
    expect(designOf({ asked: true, failed: true })).toBe("failed");
    // Nobody to ask for (the sign-in screen, a component drawn on its own): no frame of either design.
    expect(designOf({ asked: false, failed: false })).toBe(false);
  });

  test("a failed read is said as OpenBot holding off, and asked again later each time", () => {
    designAnswered();
    // A proxy's 503 for a server that is down: no sentence of OpenBot's, no Retry-After.
    const proxy = new ClientError(
      "Couldn't load what OpenBot offers you.",
      503,
    );
    const first = new DesignUnknownError(proxy, 1000, 1);
    expect(unavailableSaid(first)).toBe(DESIGN_UNKNOWN_SAID);
    expect(askAgainAfterMs(first)).toBe(2_000);
    // The same failure thrown again, by a frame drawn again, is not a second failure.
    expect(new DesignUnknownError(proxy, 1000, 1).retryAfterMs).toBe(2_000);
    expect(new DesignUnknownError(proxy, 2000, 1).retryAfterMs).toBe(4_000);
    expect(new DesignUnknownError(proxy, 3000, 1).retryAfterMs).toBe(8_000);
    designAnswered();
    expect(new DesignUnknownError(proxy, 4000, 1).retryAfterMs).toBe(2_000);
    // OpenBot's own 503, with its sentence and its wait: those are said and kept.
    const moving = new ClientError(
      "Couldn't load what OpenBot offers you.",
      503,
      undefined,
      { detail: "OpenBot is moving this organization. Try again in a moment." },
      7_000,
    );
    const held = new DesignUnknownError(moving, 5000, 1);
    expect(unavailableSaid(held)).toBe(
      "OpenBot is moving this organization. Try again in a moment.",
    );
    expect(askAgainAfterMs(held)).toBe(7_000);
  });

  test("the wait doubles up to a minute, half of it at random", () => {
    expect(designAskAgainMs(0, 0)).toBe(1_000);
    expect(designAskAgainMs(0, 1)).toBe(2_000);
    expect(designAskAgainMs(10, 1)).toBe(60_000);
    expect(designAskAgainMs(10, 0)).toBe(30_000);
  });
});
