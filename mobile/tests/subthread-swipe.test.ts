/**
 * A swipe on a Subthreads row, held to the design's gesture contract: what starts one, what a release does, and that a
 * row whose action needs a tap (Pin) never completes on a swipe however far or fast. Inputs are touches as a phone
 * reports them on a 390-point-wide window.
 */
import { expect, test } from "bun:test";
import {
  abandoned,
  claim,
  dropIndex,
  fullSwipeDistance,
  release,
  stretched,
  yieldOffset,
} from "../src/subthreads/swipe";

const WIDTH = 390;

test("a swipe starts after 9 points sideways at 1.35 to 1, never in the system's edges, and gives way to a scroll", () => {
  // Undecided until 9 points across.
  expect(claim(-8, 0, 200, WIDTH)).toBe("wait");
  expect(claim(-9, 0, 200, WIDTH)).toBe("swipe");
  // Diagonal: 1.35 times the vertical, or it waits.
  expect(claim(-13, 10, 200, WIDTH)).toBe("wait");
  expect(claim(-13.5, 10, 200, WIDTH)).toBe("swipe");
  // The list owns vertical travel.
  expect(claim(-3, 7, 200, WIDTH)).toBe("scroll");
  expect(claim(5, -12, 200, WIDTH)).toBe("scroll");
  // From the outer 24 points, heading off the edge: the system's back or forward gesture.
  expect(claim(20, 0, 10, WIDTH)).toBe("scroll");
  expect(claim(-20, 0, WIDTH - 10, WIDTH)).toBe("scroll");
  // From the edge but heading in: a swipe.
  expect(claim(-20, 0, 10, WIDTH)).toBe("swipe");
  // A swipe under way that goes down further than 64 points and than across is a scroll after all.
  expect(abandoned(-40, 65)).toBe(true);
  expect(abandoned(-80, 70)).toBe(false);
});

test("a full swipe is 40% of the row, bounded by 116 and 156 points", () => {
  expect(fullSwipeDistance(390)).toBe(156);
  expect(fullSwipeDistance(340)).toBe(136);
  expect(fullSwipeDistance(200)).toBe(116);
});

test("released, a swipe reveals from 32 points, or 18 above 600 points a second; a fast reversal cancels", () => {
  // Pin's row: its action needs a tap, so no full swipe.
  expect(release(-31, 0, null)).toBe("close");
  expect(release(-32, 0, null)).toBe("reveal");
  expect(release(-18, -601, null)).toBe("reveal");
  expect(release(-18, -600, null)).toBe("close");
  expect(release(-17, -2000, null)).toBe("close");
  // Moving back the other way faster than 400 points a second cancels.
  expect(release(-60, 400, null)).toBe("close");
  expect(release(-60, 399, null)).toBe("reveal");
});

test("a row whose action needs a tap never completes on a swipe, however long or fast", () => {
  for (const offset of [-84, -156, -300, -WIDTH])
    for (const velocity of [0, -800, -3000])
      expect(release(offset, velocity, null)).not.toBe("commit");
  // A reversible dismissal completes only past the full-swipe distance, and not on a fast reversal.
  const full = fullSwipeDistance(WIDTH);
  expect(release(-full, 0, full)).toBe("commit");
  expect(release(-(full - 1), 0, full)).toBe("reveal");
  expect(release(-full, 500, full)).toBe("close");
});

test("past its action the row stretches 18% of the extra travel, at most 30 points", () => {
  expect(stretched(-50, 84)).toBe(-50);
  expect(stretched(-84, 84)).toBe(-84);
  expect(stretched(-134, 84)).toBe(-93);
  expect(stretched(-400, 84)).toBe(-114);
});

test("a lifted pin lands past the middle of a neighbour, and the rows between step aside", () => {
  const heights = [68, 68, 48, 68];
  expect(dropIndex(heights, 0, 33)).toBe(0);
  expect(dropIndex(heights, 0, 34)).toBe(1);
  expect(dropIndex(heights, 0, 68 + 24)).toBe(2);
  expect(dropIndex(heights, 0, 1000)).toBe(3);
  expect(dropIndex(heights, 3, -24)).toBe(2);
  expect(dropIndex(heights, 3, -1000)).toBe(0);
  expect([0, 1, 2, 3].map((i) => yieldOffset(i, 0, 2, 68))).toEqual([
    0, -68, -68, 0,
  ]);
  expect([0, 1, 2, 3].map((i) => yieldOffset(i, 3, 1, 68))).toEqual([
    0, 68, 68, 0,
  ]);
});
