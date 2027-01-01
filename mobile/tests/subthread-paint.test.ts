/**
 * A subthread row's colours in the new design come from its Bot's finish, as the design paints its list
 * (prototype.html: `.recentChat:has([aria-current])` fills with the finish's `selected`, outlines with its `edge`, and
 * turns its marks to `onSelected`). Every one of the 16 finishes, in light and dark, is held to it.
 */
import { expect, test } from "bun:test";
import { FINISHES } from "../src/finishes";
import { rowLook, rowPaint } from "../src/subthreads/paint";

const paints = FINISHES.flatMap((finish) =>
  (["light", "dark"] as const).map((scheme) => ({
    name: `${finish.name} ${scheme}`,
    paint: finish[scheme],
  })),
);

test("a row that isn't open: marks in the Bot's badge, no fill, no edge", () => {
  for (const { paint } of paints)
    expect(rowLook(rowPaint(paint), false)).toEqual({ mark: paint.badge });
});

test("the open row: the finish's selected fill, its marks in onSelected where the finish has one", () => {
  for (const { name, paint } of paints) {
    const look = rowLook(rowPaint(paint), true);
    expect({ name, fill: look.fill, mark: look.mark }).toEqual({
      name,
      fill: paint.selected,
      mark: paint.onSelected ?? paint.badge,
    });
  }
  // Warm finishes are why: their badge is too light on their own selected fill.
  const orange = FINISHES.find((finish) => finish.name === "orange")?.light;
  expect(orange?.onSelected).toBeDefined();
  expect(
    rowLook(rowPaint(orange as NonNullable<typeof orange>), true).mark,
  ).toBe(orange?.onSelected);
});

test("the open row is outlined only where the finish has a real edge (Marble in light, Onyx in dark)", () => {
  const edged = paints
    .filter(({ paint }) => rowLook(rowPaint(paint), true).edge)
    .map(({ name }) => name);
  expect(edged).toEqual(["white light", "black dark"]);
});

test("no finish known yet: the row draws with the scheme's own colours", () => {
  expect(rowLook(undefined, true)).toEqual({});
});
