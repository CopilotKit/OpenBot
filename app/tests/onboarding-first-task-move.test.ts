import { expect, test } from "bun:test";
import { middlePlaces } from "@/lib/onboarding/first-task-move";

/**
 * Where the first task's Bot and greeting start, in the middle of the screen, as a transform from
 * their places in the conversation: a move and one scale, never a stretch on one axis.
 */

const stage = { left: 0, top: 0, width: 1440, height: 900 };

test("on a wide screen the pair sits in the middle, the greeting a quarter larger", () => {
  const places = middlePlaces({
    stage,
    who: { left: 352, top: 56, width: 330, height: 96 },
    greeting: { left: 352, top: 176, width: 320, height: 48 },
  });
  expect(places.who).toEqual({ x: 203, y: 304, scale: 1 });
  expect(places.greeting).toEqual({ x: 168, y: 304, scale: 1.25 });
});

test("on a phone the greeting's scale is cut so it keeps 16px a side", () => {
  const { greeting } = middlePlaces({
    stage: { left: 0, top: 0, width: 390, height: 844 },
    who: null,
    greeting: { left: 16, top: 176, width: 320, height: 48 },
  });
  expect(greeting.scale).toBeCloseTo(358 / 320, 5);
  expect(greeting.x).toBeCloseTo(0, 5);
  expect(greeting.y).toBeCloseTo((844 - 48 * (358 / 320)) / 2 - 176, 5);
});

test("a greeting already as wide as the screen allows is never made smaller", () => {
  const { greeting } = middlePlaces({
    stage: { left: 0, top: 0, width: 390, height: 844 },
    who: null,
    greeting: { left: 16, top: 176, width: 358, height: 72 },
  });
  expect(greeting.scale).toBe(1);
});

test("with no Bot there is no place for one", () => {
  expect(
    middlePlaces({
      stage,
      who: null,
      greeting: { left: 352, top: 176, width: 320, height: 48 },
    }).who,
  ).toBeNull();
});

test("a stage that isn't at the window's corner centers in the stage", () => {
  const { greeting } = middlePlaces({
    stage: { left: 100, top: 40, width: 800, height: 600 },
    who: null,
    greeting: { left: 116, top: 200, width: 320, height: 48 },
  });
  // Scaled 400 × 60: its top left at (100 + 200, 40 + 270).
  expect(greeting).toEqual({ x: 184, y: 110, scale: 1.25 });
});
