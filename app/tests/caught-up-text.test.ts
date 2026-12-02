import { expect, test } from "bun:test";
import { caughtUpText, eventSeq } from "@/lib/copilot/caught-up-text";

/*
 * FOUND ON OPENBOT CLOUD (1.2.7), in Safari on a phone: a reply's socket dropped and came back part
 * way, the gateway sent what it had stored of the reply as one out-of-order block, and the reply drew
 * as "...Both were shownKiro helpbuild an applicatiuick is where emplto work with agentere shown...".
 * These are the events a run's stream brings, numbered as the gateway numbers them, and what of
 * them is drawn.
 */

const REPLY =
  "Kiro helps a team build an application, and Quick is where employees go to work with agents.";
const PIECES = Array.from({ length: Math.ceil(REPLY.length / 9) }, (_, at) =>
  REPLY.slice(at * 9, at * 9 + 9),
);
const seqOf = (index: number) => 2 + index;

type Event = { type: string; messageId?: string; delta?: string };
const started: Event = { type: "RUN_STARTED" };
const opened: Event = { type: "TEXT_MESSAGE_START", messageId: "answer" };
const piece = (index: number): Event => ({
  type: "TEXT_MESSAGE_CONTENT",
  messageId: "answer",
  delta: PIECES[index],
});

/** What is drawn of the reply from these numbered events, and whether the stream was caught up. */
function draw(events: [Event, number][]) {
  const rule = caughtUpText();
  let text = "";
  for (const [event, seq] of events)
    if (rule.take(event, seq) && event.type === "TEXT_MESSAGE_CONTENT")
      text += event.delta ?? "";
  return { text, caughtUp: rule.caughtUp() };
}

const live = (from: number, to: number): [Event, number][] =>
  Array.from({ length: to - from }, (_, at) => [
    piece(from + at),
    seqOf(from + at),
  ]);

test("a stream heard in order is drawn whole and is not read back", () => {
  expect(draw([[started, 0], [opened, 1], ...live(0, PIECES.length)])).toEqual({
    text: REPLY,
    caughtUp: false,
  });
});

test("the gateway's block after the socket comes back is left out, and the rest drawn in order", () => {
  // Four pieces heard, the socket drops while three more are written, and it comes back: the block
  // holds the stored pieces 0, 2, 3, 5, 6 (a batch stored out of order) under the number of 6.
  const block: Event = {
    ...piece(6),
    delta: [0, 2, 3, 5, 6].map((index) => PIECES[index]).join(""),
  };
  const drawn = draw([
    [started, 0],
    [opened, 1],
    ...live(0, 4),
    [block, seqOf(6)],
    ...live(7, PIECES.length),
  ]);
  // Before: the block's pieces were added on, "Kiro helps a team build an aKiro he team build..."
  expect(drawn.caughtUp).toBe(true);
  expect(drawn.text).toBe(
    PIECES.slice(0, 4).join("") + PIECES.slice(7).join(""),
  );
  // What is drawn is the stored reply with a stretch missing, never out of order, so the stored
  // copy read back is the longer and takes its place.
  expect(REPLY.length).toBeGreaterThan(drawn.text.length);
});

test("a join that replays the run from its start draws nothing twice", () => {
  // The page's own join replays the run's start and its pieces from the beginning, then goes on.
  const drawn = draw([
    [started, 0],
    [opened, 1],
    ...live(0, 5),
    [started, 0],
    [opened, 1],
    ...live(0, PIECES.length),
  ]);
  expect(drawn).toEqual({ text: REPLY, caughtUp: true });
});

test("the next run of a turn is numbered from its own start and drawn whole", () => {
  const next: Event = {
    type: "TEXT_MESSAGE_CONTENT",
    messageId: "after-step",
    delta: "Done.",
  };
  const drawn = draw([
    [started, 0],
    [opened, 1],
    ...live(0, PIECES.length),
    [{ type: "RUN_FINISHED" }, seqOf(PIECES.length) + 1],
    [started, 0],
    [{ type: "TEXT_MESSAGE_START", messageId: "after-step" }, 1],
    [next, 2],
  ]);
  expect(drawn).toEqual({ text: `${REPLY}Done.`, caughtUp: false });
});

test("only the gateway's numbers count: an event without one is drawn as it comes", () => {
  expect(eventSeq({ metadata: { cpki_event_seq: 7 } })).toBe(7);
  expect(eventSeq({ metadata: { cpki_event_id: "event-7" } })).toBeNull();
  expect(eventSeq({ type: "TEXT_MESSAGE_CONTENT" })).toBeNull();
  expect(eventSeq(null)).toBeNull();
});
