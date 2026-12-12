import { expect, test } from "bun:test";
import { appendFileSync, readFileSync } from "node:fs";

/**
 * For the never-back-*.fixture.ts files, run by scripts/date-bomb.test.ts through a time-of-day leg
 * (`run --at`): each file reads the times the files before it wrote down (DATE_BOMB_LEDGER, as a
 * database keeps an earlier file's rows), finds every one in its own past, and then writes its own.
 * When each file put the clock back to the same moment, the second file found the first's time
 * ahead of its clock, as a backend test found an earlier file's rows newer than "now" (backend run
 * 48954652910).
 */
export function neverBack(name: string): void {
  test(`${name}: what earlier files wrote down is in this file's past`, async () => {
    const ledger = process.env.DATE_BOMB_LEDGER as string;
    let earlier: number[] = [];
    try {
      earlier = readFileSync(ledger, "utf8")
        .split("\n")
        .filter(Boolean)
        .map(Number);
    } catch {
      // The first file.
    }
    const now = Date.now();
    for (const at of earlier) expect(at).toBeLessThan(now);
    // Long enough that a clock put back to the same moment reads before it in the next file.
    await Bun.sleep(300);
    appendFileSync(ledger, `${Date.now()}\n`);
  });
}
