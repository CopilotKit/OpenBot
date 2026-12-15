import { describe, expect, test } from "bun:test";
import { READING, sideRoom, WIDE } from "../src/wide";

describe("a big screen's column", () => {
  test("a phone held upright, and iPhone Duo's outer display, are not wide", () => {
    for (const width of [375, 402, 440, 466]) expect(width >= WIDE).toBe(false);
  });

  test("iPhone Duo open is wide", () => {
    expect(951 >= WIDE).toBe(true);
  });

  test("the column sits in the middle of what the side bars leave", () => {
    // iPhone Duo open: 951 points across, 84 of them the tab bar's rail and the status bar.
    const side = sideRoom(951 - 84);
    expect(side * 2 + READING).toBeLessThanOrEqual(951 - 84);
    expect(side).toBe(113);
  });

  test("narrower than the column, a page keeps a phone's margins", () => {
    expect(sideRoom(402)).toBe(0);
    expect(sideRoom(402, 16)).toBe(16);
    expect(sideRoom(READING)).toBe(0);
  });
});
