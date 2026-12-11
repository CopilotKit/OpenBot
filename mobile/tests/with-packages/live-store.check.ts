/**
 * The runs a conversation draws, between its live socket and the screen (../src/live-store.ts): every event is heard as
 * it comes, and what is drawn changes at most once a frame.
 */
import { expect, test } from "bun:test";
import type { LiveRuns } from "../../src/live-run";
import { type Frames, liveStore } from "../../src/live-store";

/** Frames run by hand: `next()` runs the frame asked for, as the screen's next frame would. */
function handFrames() {
  let waiting: { id: number; draw: () => void } | null = null;
  let asked = 0;
  const frames: Frames = {
    request(draw) {
      asked += 1;
      waiting = { id: asked, draw };
      return asked;
    },
    cancel(frame) {
      if (waiting?.id === frame) waiting = null;
    },
  };
  return {
    frames,
    asked: () => asked,
    waiting: () => waiting !== null,
    next() {
      const frame = waiting;
      waiting = null;
      frame?.draw();
    },
  };
}

const run = (id: string, ended = false) => ({
  id,
  ended,
  messages: [],
  tools: [],
});
const add =
  (id: string) =>
  (runs: LiveRuns): LiveRuns => [...runs, run(id)];

test("changes heard within a frame are drawn once, on the frame", () => {
  const hand = handFrames();
  const store = liveStore(hand.frames);
  let drawings = 0;
  store.subscribe(() => {
    drawings += 1;
  });
  store.change(add("r1"));
  store.change(add("r2"));
  store.change(add("r3"));
  expect(hand.asked()).toBe(1);
  expect(store.drawn()).toEqual([]);
  expect(store.heard().map((held) => held.id)).toEqual(["r1", "r2", "r3"]);
  hand.next();
  expect(drawings).toBe(1);
  expect(store.drawn()).toBe(store.heard());
});

test("a change that changes nothing asks for no frame and draws nothing", () => {
  const hand = handFrames();
  const store = liveStore(hand.frames);
  let drawings = 0;
  store.subscribe(() => {
    drawings += 1;
  });
  store.change((runs) => runs.filter(() => true));
  store.changeNow((runs) => [...runs]);
  expect(hand.asked()).toBe(0);
  expect(drawings).toBe(0);
});

test("a change drawn at once takes the ones waiting for their frame with it", () => {
  const hand = handFrames();
  const store = liveStore(hand.frames);
  let drawings = 0;
  store.subscribe(() => {
    drawings += 1;
  });
  store.change(add("r1"));
  store.changeNow((runs) => runs.map((held) => ({ ...held, ended: true })));
  expect(drawings).toBe(1);
  expect(store.drawn()).toEqual([run("r1", true)]);
  // The frame it would have been drawn on is let go.
  expect(hand.waiting()).toBe(false);
  hand.next();
  expect(drawings).toBe(1);
});

test("a listener that left hears nothing more", () => {
  const hand = handFrames();
  const store = liveStore(hand.frames);
  let drawings = 0;
  const leave = store.subscribe(() => {
    drawings += 1;
  });
  leave();
  store.changeNow(add("r1"));
  expect(drawings).toBe(0);
  expect(store.drawn().map((held) => held.id)).toEqual(["r1"]);
});
