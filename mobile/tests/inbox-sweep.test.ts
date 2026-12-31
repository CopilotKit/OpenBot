/**
 * An Inbox row's swipe (src/inbox/sweep.ts), held to the design's gesture contract with real touch tracks: the exact
 * thresholds, the list keeping vertical travel, the system keeping its edge, and above all that no swipe ever starts
 * work. Every way a gesture can end is mapped to what it asks for, and the only things it can ask for are "review"
 * (open the row, only looking) and "dismiss" (with Undo).
 */
import { describe, expect, test } from "bun:test";
import {
  fullSwipe,
  intentOf,
  restingFor,
  runSweep,
  SWEEP,
  type Touch,
} from "../src/inbox/sweep";

const ROW = { width: 378, screenWidth: 390, canReview: true, canDismiss: true };

/** A track from (x, y) by (dx, dy) in `steps` moves, `ms` apart. */
function track(
  from: { x: number; y: number },
  by: { dx: number; dy: number },
  steps = 10,
  ms = 16,
): Touch[] {
  return Array.from({ length: steps + 1 }, (_, index) => ({
    x: from.x + (by.dx * index) / steps,
    y: from.y + (by.dy * index) / steps,
    t: index * ms,
  }));
}

/** A slow drag: each move far apart in time, so it is no flick. */
const slow = (dx: number, dy = 0) =>
  track({ x: 195, y: 300 }, { dx, dy }, 10, 100);

describe("the contract's numbers", () => {
  test("a full swipe is 40% of the row, between 116 and 156 points", () => {
    expect(fullSwipe(378)).toBeCloseTo(151.2, 6);
    expect(fullSwipe(200)).toBe(116);
    expect(fullSwipe(600)).toBe(156);
    expect(SWEEP.action).toBe(98);
  });

  test("a swipe starts at 9 points sideways, not before", () => {
    expect(runSweep(ROW, slow(8)).state.active).toBe(false);
    expect(runSweep(ROW, slow(9)).state.active).toBe(true);
  });

  test("it must go 1.35 times further sideways than down", () => {
    // 12 across and 9 down: 12 < 1.35 * 9, still the list's to decide.
    const steep = [
      { x: 195, y: 300, t: 0 },
      { x: 207, y: 309, t: 100 },
    ];
    expect(runSweep(ROW, steep).state.active).toBe(false);
    // 12 across and 8 down: 12 >= 1.35 * 8, a swipe.
    const flat = [
      { x: 195, y: 300, t: 0 },
      { x: 207, y: 308, t: 100 },
    ];
    expect(runSweep(ROW, flat).state.active).toBe(true);
  });

  test("letting go at 32 points reveals; 31 does not, unless flicked past 18 faster than 600 a second", () => {
    expect(runSweep(ROW, slow(32)).end).toEqual({
      kind: "reveal",
      side: "review",
    });
    expect(runSweep(ROW, slow(-32)).end).toEqual({
      kind: "reveal",
      side: "dismiss",
    });
    expect(runSweep(ROW, slow(31)).end).toEqual({ kind: "close" });
    // 20 points in 30 ms: about 670 points a second at the end.
    const flick = track({ x: 195, y: 300 }, { dx: 20, dy: 0 }, 2, 15);
    expect(runSweep(ROW, flick).end).toEqual({
      kind: "reveal",
      side: "review",
    });
    const slowShort = track({ x: 195, y: 300 }, { dx: 20, dy: 0 }, 2, 200);
    expect(runSweep(ROW, slowShort).end).toEqual({ kind: "close" });
  });

  test("past the full swipe it is ready, and letting go does it", () => {
    const right = runSweep(ROW, slow(fullSwipe(ROW.width)));
    expect(right.state.ready).toBe(true);
    expect(right.end).toEqual({ kind: "commit", side: "review" });
    expect(runSweep(ROW, slow(-160)).end).toEqual({
      kind: "commit",
      side: "dismiss",
    });
    expect(runSweep(ROW, slow(150)).state.ready).toBe(false);
  });

  test("past the full swipe the row follows a little, at most 30 points more", () => {
    const far = runSweep(ROW, slow(-400)).state;
    expect(Math.abs(far.slide)).toBeLessThanOrEqual(
      fullSwipe(ROW.width) + SWEEP.overPull,
    );
    expect(Math.abs(far.slide)).toBeGreaterThan(fullSwipe(ROW.width));
  });

  test("a reversal faster than 400 points a second cancels a full swipe", () => {
    const out = slow(-170);
    const last = out.at(-1) as Touch;
    const back = [...out, { x: last.x + 10, y: 300, t: last.t + 20 }];
    expect(runSweep(ROW, back).end).toEqual({ kind: "close" });
  });

  test("a revealed row rests on its action, 98 points over", () => {
    expect(restingFor({ kind: "reveal", side: "review" })).toBe(98);
    expect(restingFor({ kind: "reveal", side: "dismiss" })).toBe(-98);
    expect(restingFor({ kind: "close" })).toBe(0);
  });
});

describe("the list and the system keep what is theirs", () => {
  test("a touch that goes down first is the list's: the row never moves", () => {
    const scroll = track({ x: 195, y: 300 }, { dx: 30, dy: 200 });
    const run = runSweep(ROW, scroll);
    expect(run.state.reset).toBe(true);
    expect(run.state.slide).toBe(0);
    expect(intentOf(run.end)).toBeNull();
  });

  test("a swipe that turns to scrolling resets past 64 points down", () => {
    const sideways = slow(-60);
    const last = sideways.at(-1) as Touch;
    const turned = [...sideways, { x: last.x, y: 300 + 80, t: last.t + 100 }];
    const run = runSweep(ROW, turned);
    expect(run.state.reset).toBe(true);
    expect(intentOf(run.end)).toBeNull();
  });

  test("a swipe from the edge it moves away from is the system's back gesture", () => {
    const fromEdge = track({ x: 10, y: 300 }, { dx: 200, dy: 0 });
    expect(runSweep(ROW, fromEdge).state.reset).toBe(true);
    const fromRight = track({ x: 380, y: 300 }, { dx: -200, dy: 0 });
    expect(runSweep(ROW, fromRight).state.reset).toBe(true);
  });

  test("cancelled by the system (a second finger, the list scrolling), it does nothing", () => {
    const run = runSweep(ROW, slow(-200), true);
    expect(intentOf(run.end)).toBeNull();
  });

  test("a row with no dismissal never slides left", () => {
    const run = runSweep({ ...ROW, canDismiss: false }, slow(-200));
    expect(run.state.slide).toBe(0);
    expect(intentOf(run.end)).toBeNull();
  });

  test("a row open on review closes on a drag back, and never goes through to dismiss", () => {
    const run = runSweep({ ...ROW, resting: 98 }, slow(-300));
    expect(run.state.slide).toBe(0);
    expect(run.end.kind).toBe("close");
  });
});

describe("no swipe starts work", () => {
  // Every gesture we can think of, long, short, flicked, reversed, scrolled, interrupted: none asks for anything but
  // looking or dismissing, and a long swipe right only opens the review.
  const gestures: [string, Touch[], boolean][] = [
    ["long swipe right", slow(380), false],
    ["long swipe left", slow(-380), false],
    ["full swipe right", slow(160), false],
    [
      "flick right",
      track({ x: 195, y: 300 }, { dx: 120, dy: 0 }, 3, 10),
      false,
    ],
    [
      "interrupted vertical scroll",
      track({ x: 195, y: 300 }, { dx: 140, dy: 400 }),
      false,
    ],
    ["swipe then scroll", [...slow(140), { x: 335, y: 420, t: 1100 }], false],
    ["cancelled long swipe", slow(380), true],
    ["edge swipe", track({ x: 5, y: 300 }, { dx: 380, dy: 0 }), false],
  ];
  for (const [name, touches, cancelled] of gestures)
    test(name, () => {
      const intent = intentOf(runSweep(ROW, touches, cancelled).end);
      expect([null, "review", "dismiss"]).toContain(intent);
    });

  test("a long swipe right opens the review and nothing else", () => {
    expect(intentOf(runSweep(ROW, slow(380)).end)).toBe("review");
  });

  test("an interrupted vertical scroll asks for nothing at all", () => {
    expect(
      intentOf(
        runSweep(ROW, track({ x: 195, y: 300 }, { dx: 140, dy: 400 })).end,
      ),
    ).toBeNull();
  });
});
