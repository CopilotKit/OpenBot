import { describe, expect, test } from "bun:test";
import {
  dragOffset,
  fullSwipeLimit,
  midDragAborts,
  recognise,
  releaseResult,
  releaseVelocity,
  rubberBand,
  SWIPE_SPRING,
  springVelocity,
} from "@/lib/phone/swipe-rules";

/**
 * A phone list row's swipe keeps the design's numbers (prototype `reading` module, 20401-20466, and
 * HANDOFF's gesture contract): a slow vertical drag or an unsure diagonal is the list's, a start at
 * the screen's edge is the system's Back, a short swipe only reveals, and only a deliberate full swipe
 * on an Inbox row acts. Each case is a real phone's: a 390px-wide iPhone and a 290px-wide row in it.
 */

const PHONE = 390;

describe("whether a finger's travel is a swipe", () => {
  const at = (dx: number, dy: number, startX = 200) =>
    recognise({ dx, dy, startX, viewportWidth: PHONE });

  test("a vertical drag is the list's: past 6px, more down than across", () => {
    expect(at(2, 7)).toBe("abort");
    expect(at(-5, 7)).toBe("abort");
    // 6px down is not yet a scroll; neither is down equal to across.
    expect(at(2, 6)).toBe("wait");
    expect(at(8, 8)).toBe("wait");
  });

  test("a swipe needs 9px across, and 1.35 times more across than down", () => {
    expect(at(8, 0)).toBe("wait");
    expect(at(9, 0)).toBe("swipe");
    expect(at(-9, 0)).toBe("swipe");
    // A diagonal: 12px across and 9px down is 1.33 to 1, not enough: not yet a swipe.
    expect(at(12, 9)).toBe("wait");
    expect(at(12, 8.8)).toBe("swipe");
    expect(at(13.6, 10)).toBe("swipe");
    expect(at(13.4, 10)).toBe("wait");
    // And once it goes on more down than across, it is the list's.
    expect(at(12, 13)).toBe("abort");
  });

  test("a start within 24px of the edge it moves away from is the system's", () => {
    // Right from the left edge: the system's Back.
    expect(at(20, 0, 23)).toBe("abort");
    expect(at(20, 0, 24)).toBe("swipe");
    // Left from the right edge.
    expect(at(-20, 0, PHONE - 23)).toBe("abort");
    expect(at(-20, 0, PHONE - 24)).toBe("swipe");
    // Toward the edge it is near is the row's.
    expect(at(-20, 0, 10)).toBe("swipe");
    expect(at(20, 0, PHONE - 10)).toBe("swipe");
  });

  test("once swiping, down past the larger of 64px and the travel across ends it", () => {
    expect(midDragAborts(40, 64)).toBe(false);
    expect(midDragAborts(40, 65)).toBe(true);
    expect(midDragAborts(-100, 100)).toBe(false);
    expect(midDragAborts(-100, 101)).toBe(true);
  });
});

describe("how far the row goes", () => {
  test("a full swipe is 40% of the row, held between 116 and 156px", () => {
    expect(fullSwipeLimit(290)).toBe(116);
    expect(fullSwipeLimit(390)).toBe(156);
    expect(fullSwipeLimit(350)).toBe(140);
    expect(fullSwipeLimit(200)).toBe(116);
    expect(fullSwipeLimit(800)).toBe(156);
  });

  test("past its limit the row follows at 0.18 of the finger, at most 30px more", () => {
    expect(rubberBand(84, 84)).toBe(84);
    expect(rubberBand(50, 84)).toBe(50);
    expect(rubberBand(134, 84)).toBeCloseTo(84 + 50 * 0.18, 10);
    expect(rubberBand(84 + 500, 84)).toBe(114);
    expect(rubberBand(156 + 200, 156)).toBe(186);
  });

  test("a row with no right-hand action can't be pulled right; an open row only closes when dragged back", () => {
    expect(dragOffset({ initial: 0, dx: 40, hasStart: false })).toBe(0);
    expect(dragOffset({ initial: 0, dx: 40, hasStart: true })).toBe(40);
    expect(dragOffset({ initial: 0, dx: -40, hasStart: false })).toBe(-40);
    // Open on the left (Dismiss showing, -98): dragged right far, it stops at closed.
    expect(dragOffset({ initial: -98, dx: 60, hasStart: true })).toBe(-38);
    expect(dragOffset({ initial: -98, dx: 200, hasStart: true })).toBe(0);
    // Open on the right (review showing, 98): dragged left far, it stops at closed.
    expect(dragOffset({ initial: 98, dx: -200, hasStart: true })).toBe(0);
  });
});

describe("what letting go does", () => {
  test("a reveal: 32px out, or 18px moving faster than 600px/s", () => {
    expect(releaseResult({ offset: -32, velocity: 0, ready: false })).toEqual({
      kind: "reveal",
      side: "end",
    });
    expect(releaseResult({ offset: -31, velocity: 0, ready: false })).toEqual({
      kind: "close",
    });
    expect(
      releaseResult({ offset: -18, velocity: -601, ready: false }),
    ).toEqual({ kind: "reveal", side: "end" });
    expect(
      releaseResult({ offset: -18, velocity: -600, ready: false }),
    ).toEqual({ kind: "close" });
    expect(
      releaseResult({ offset: -17, velocity: -900, ready: false }),
    ).toEqual({ kind: "close" });
    expect(releaseResult({ offset: 40, velocity: 0, ready: false })).toEqual({
      kind: "reveal",
      side: "start",
    });
  });

  test("a finger moving back faster than 400px/s reveals and commits nothing", () => {
    // Row out to the left (-60), finger moving right (back) at 401px/s.
    expect(releaseResult({ offset: -60, velocity: 401, ready: false })).toEqual(
      {
        kind: "close",
      },
    );
    expect(releaseResult({ offset: -60, velocity: 400, ready: false })).toEqual(
      {
        kind: "close",
      },
    );
    expect(releaseResult({ offset: -60, velocity: 399, ready: false })).toEqual(
      {
        kind: "reveal",
        side: "end",
      },
    );
    // Past the full-swipe limit, the same reversal cancels the action.
    expect(releaseResult({ offset: -130, velocity: 401, ready: true })).toEqual(
      {
        kind: "close",
      },
    );
    expect(releaseResult({ offset: -130, velocity: 399, ready: true })).toEqual(
      {
        kind: "perform",
        side: "end",
      },
    );
    expect(releaseResult({ offset: 130, velocity: 0, ready: true })).toEqual({
      kind: "perform",
      side: "start",
    });
  });

  test("the finger's speed counts only if it moved in the last 90ms", () => {
    expect(releaseVelocity(800, 89)).toBe(800);
    expect(releaseVelocity(800, 90)).toBe(0);
    // A flick held still before lifting is a slow release: 20px out closes.
    expect(
      releaseResult({
        offset: -20,
        velocity: releaseVelocity(-900, 120),
        ready: false,
      }),
    ).toEqual({ kind: "close" });
  });

  test("the row settles on the design's spring, starting within 1000px/s", () => {
    expect(SWIPE_SPRING).toEqual({ stiffness: 790, damping: 51, mass: 0.83 });
    expect(springVelocity(2400)).toBe(1000);
    expect(springVelocity(-2400)).toBe(-1000);
    expect(springVelocity(320)).toBe(320);
  });
});
