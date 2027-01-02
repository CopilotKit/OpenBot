import { expect, test } from "bun:test";
import {
  pinDropValid,
  pinEdgeScroll,
  pinSettle,
  pinTarget,
  type RailSlot,
  railEdgeScroll,
  railLocate,
  railSettleFrames,
  slot,
} from "@/lib/sidebar-layout/drag-maths";

/*
 * Dragging in the sidebar: neighbours give way at their midpoints, a drop counts only on the list,
 * the list scrolls faster the deeper a finger sits in its edge, and rows settle back to rest.
 */

// Four pinned rows, 36px tall, as the list draws them.
const rows = [slot(0, 36), slot(36, 36), slot(72, 36), slot(108, 36)];

test("a pinned row passes a neighbour once it crosses that neighbour's middle", () => {
  expect(pinTarget(rows, 0, 17).to).toBe(0);
  const down = pinTarget(rows, 0, 19);
  expect(down.to).toBe(1);
  expect(down.shifts).toEqual([0, -36, 0, 0]);
  // Moving up, its top edge (55) is above the middle of the row above it (90), not of the next (54).
  const up = pinTarget(rows, 3, 55);
  expect(up.to).toBe(2);
  expect(up.shifts).toEqual([0, 0, 36, 0]);
});

test("a pinned row let go off the list, past its give, is no drop", () => {
  const list = { left: 0, right: 292 };
  const visible = { top: 0, bottom: 500 };
  expect(pinDropValid(300, 50, 50, list, visible, rows)).toBe(true);
  expect(pinDropValid(301, 50, 50, list, visible, rows)).toBe(false);
  expect(pinDropValid(10, 150, 150, list, visible, rows)).toBe(true);
  expect(pinDropValid(10, 151, 151, list, visible, rows)).toBe(false);
});

test("edge scrolling: nothing outside the zones, faster deeper in, never more than a frame's worth", () => {
  const box = { top: 100, bottom: 600 };
  expect(pinEdgeScroll(300, box, 16)).toBe(0);
  const shallow = pinEdgeScroll(130, box, 16);
  const deep = pinEdgeScroll(100, box, 16);
  expect(shallow).toBeLessThan(0);
  expect(deep).toBeLessThan(shallow);
  expect(pinEdgeScroll(600, box, 1000)).toBeCloseTo(34 * 0.52, 5);
  expect(railEdgeScroll(300, box, 16, false)).toBe(0);
  expect(railEdgeScroll(599, box, 16, false)).toBeGreaterThanOrEqual(1);
  expect(railEdgeScroll(101, box, 16, true)).toBeLessThanOrEqual(-1);
});

const railSlot = (i: number, extra: Partial<RailSlot> = {}): RailSlot => ({
  ...slot(i * 50, 50),
  i,
  bot: `b${i}`,
  section: "other",
  ...extra,
});

test("the rail's hit test: pair at an orb's centre, sort above or below it, join a group's heading", () => {
  const slots = [
    railSlot(0),
    railSlot(1),
    railSlot(2, { bot: undefined, group: "g1" }),
    railSlot(3, { section: "g1" }),
  ];
  const start = slots[0] as RailSlot;
  const options = { phone: false, sortOnly: false, endY: 200 };
  expect(railLocate(slots, start, 75, options)?.kind).toBe("pair");
  // 15px is the pair radius on a desktop (0.3 of a 50px row is more).
  expect(railLocate(slots, start, 90, options)?.kind).toBe("pair");
  expect(railLocate(slots, start, 91, options)).toMatchObject({
    kind: "sort",
    before: false,
  });
  // Just above the next Bot is where it already is.
  expect(railLocate(slots, start, 55, options)).toBeUndefined();
  expect(railLocate(slots, start, 125, options)).toMatchObject({
    kind: "join",
    group: "g1",
  });
  expect(railLocate(slots, start, 20, options)).toBeUndefined();
  // A shown pair holds 3px further out.
  expect(
    railLocate(slots, start, 93, { ...options, paired: slots[1] })?.kind,
  ).toBe("pair");
});

test("settling: the rail's samples end at rest, the pinned row's spring comes to rest", () => {
  const { duration, frames } = railSettleFrames(120, 2000);
  expect(duration).toBe(280);
  expect(frames).toHaveLength(25);
  expect(frames[0]).toBe(120);
  expect(frames[24]).toBe(0);
  expect(railSettleFrames(10, 0, true).duration).toBe(284);
  const pin = pinSettle(36, 0);
  expect(pin(0).value).toBe(36);
  expect(pin(2000)).toEqual({ value: 0, done: true });
});
