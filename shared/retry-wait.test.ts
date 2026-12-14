import { describe, expect, test } from "bun:test";
import { equalJitter, fullJitter, pollJitter } from "./retry-wait";

/**
 * Every retry and poll in the web app, OpenBot Mobile and OpenBot Desktop's window draws its wait
 * here. A crowd that failed together (every tab and phone a deploy cut off) must come back spread
 * over the wait, never on one beat, and no wait may be longer than the ceiling its caller set.
 */
const DRAWS = Array.from({ length: 20 }, (_, i) => i / 20);

describe("a wait drawn at random", () => {
  test("full jitter spreads a crowd anywhere from nothing up to the ceiling", () => {
    const waits = DRAWS.map((draw) => fullJitter(4_000, draw));
    expect(Math.min(...waits)).toBe(0);
    expect(Math.max(...waits)).toBeLessThanOrEqual(4_000);
    expect(new Set(waits).size).toBe(DRAWS.length);
  });

  test("equal jitter never waits less than half the ceiling, nor more than all of it", () => {
    const waits = DRAWS.map((draw) => equalJitter(4_000, draw));
    expect(Math.min(...waits)).toBe(2_000);
    expect(Math.max(...waits)).toBeLessThanOrEqual(4_000);
    expect(new Set(waits).size).toBe(DRAWS.length);
  });

  test("a poll keeps to between three quarters of its pace and all of it", () => {
    const waits = DRAWS.map((draw) => pollJitter(10_000, draw));
    expect(Math.min(...waits)).toBe(7_500);
    expect(Math.max(...waits)).toBeLessThanOrEqual(10_000);
    expect(new Set(waits).size).toBe(DRAWS.length);
  });

  test("draws at random when the caller passes no draw", () => {
    const waits = new Set(
      Array.from({ length: 50 }, () => fullJitter(1_000_000)),
    );
    // Fifty draws from a million values: equal ones would mean a fixed beat.
    expect(waits.size).toBeGreaterThan(40);
  });
});
