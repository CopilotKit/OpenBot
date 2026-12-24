/**
 * A live run drawn once a frame (../src/live-run.ts): what hasn't changed is the object it was, so its row and its card
 * aren't drawn again; a card's arguments are read once for each change; and a run that ended stays drawn until the
 * messages read back hold what it wrote.
 */
import { expect, test } from "bun:test";
import type { ConversationMessage } from "../src/api/generated/model";
import { drawable } from "../src/gallery/drawn";
import {
  asMessages,
  caughtUp,
  type LiveRuns,
  reduce,
  settle,
} from "../src/live-run";
import type { LiveEvent } from "../src/live-thread";

const started = (runId: string): LiveEvent => ({ type: "RUN_STARTED", runId });
const start = (runId: string, messageId: string): LiveEvent => ({
  type: "TEXT_MESSAGE_START",
  runId,
  messageId,
  role: "assistant",
});
const words = (messageId: string, delta: string): LiveEvent => ({
  type: "TEXT_MESSAGE_CONTENT",
  messageId,
  delta,
});
const finished = (runId: string): LiveEvent => ({
  type: "RUN_FINISHED",
  runId,
});
const failed = (runId: string): LiveEvent => ({
  type: "RUN_ERROR",
  runId,
  message: "The model stopped.",
});
const tool = (toolCallId: string, parentMessageId: string): LiveEvent => ({
  type: "TOOL_CALL_START",
  toolCallId,
  toolCallName: "showBarChart",
  parentMessageId,
});
const args = (toolCallId: string, delta: string): LiveEvent => ({
  type: "TOOL_CALL_ARGS",
  toolCallId,
  delta,
});
const play = (events: LiveEvent[], from: LiveRuns = []) =>
  events.reduce(reduce, from);
const bot = (id: string, text: string): ConversationMessage => ({
  id,
  role: "bot",
  personId: null,
  botId: "b1",
  text,
  status: "completed",
  createdAt: "2026-11-30T10:00:00.000Z",
});

test("a reply that hasn't changed is the same object, while the run writes another", () => {
  const first = play([
    started("f1"),
    start("f1", "fa"),
    words("fa", "First."),
    start("f1", "fb"),
    words("fb", "Sec"),
  ]);
  const [writing, done] = asMessages(first, []);
  const later = play([words("fb", "ond")], first);
  const [writingNow, doneNow] = asMessages(later, []);
  expect(doneNow).toBe(done as ConversationMessage);
  expect(writingNow).not.toBe(writing as ConversationMessage);
  expect(writingNow?.text).toBe("Second");
  // Drawn again with nothing new, every message is the one it was.
  expect(asMessages(later, [])).toEqual([writingNow, doneNow]);
  expect(asMessages(later, [])[0]).toBe(writingNow as ConversationMessage);
});

test("a card's arguments are read once for each change, and the same arguments answer the same card", () => {
  const drawing = play([
    started("c1"),
    start("c1", "cm"),
    tool("ct", "cm"),
    args("ct", '{"title":"Sales","points":[{"label":"Mon","value":3}'),
  ]);
  const card = asMessages(drawing, [])[0]?.components?.[0];
  expect(card?.arguments).toEqual({
    title: "Sales",
    points: [{ label: "Mon", value: 3 }],
  });
  // The run writes words: the card is the one it was.
  const writing = play([words("cm", "Here it is.")], drawing);
  expect(asMessages(writing, [])[0]?.components?.[0]).toBe(card);
  // More of its arguments: a new card, with them.
  const more = play([args("ct", ',{"label":"Tue","value":5}')], writing);
  const grown = asMessages(more, [])[0]?.components?.[0];
  expect(grown).not.toBe(card);
  expect(grown?.arguments.points).toHaveLength(2);
});

test("a message's components read again are the same objects", () => {
  const read = {
    components: [
      { toolCallId: "t1", name: "showNotice", arguments: { title: "Hi" } },
      { toolCallId: "t2", name: "somethingNew", arguments: {} },
    ],
  };
  const drawn = drawable(read);
  expect(drawable(read)).toBe(drawn);
  // A new list keeping an entry keeps its card.
  expect(drawable({ components: [...read.components] })[0]).toBe(drawn[0]);
});

test("a run that ended stays drawn until the messages hold its reply by id", () => {
  const ended = play([
    started("s1"),
    start("s1", "sm"),
    words("sm", "Done."),
    finished("s1"),
  ]);
  // The messages read back don't hold the reply yet: it stays.
  expect(settle(ended, { read: [], afterEnd: true })).toEqual(ended);
  expect(
    settle(ended, { read: [bot("older", "Hello.")], afterEnd: true }),
  ).toEqual(ended);
  // They hold it: it goes.
  expect(
    settle(ended, { read: [bot("sm", "Done.")], afterEnd: false }),
  ).toEqual([]);
});

test("a reply held only by its words goes only in a read made after the run ended", () => {
  const ended = play([
    started("w1"),
    start("w1", "wm"),
    words("wm", "Done."),
    finished("w1"),
  ]);
  // An older reply that said the same is not this one.
  expect(
    settle(ended, { read: [bot("other", "Done.")], afterEnd: false }),
  ).toEqual(ended);
  expect(
    settle(ended, { read: [bot("other", "Done. ")], afterEnd: true }),
  ).toEqual([]);
});

test("a read made after the end that holds one of a run's replies holds the run, as a group keeps only the last", () => {
  const ended = play([
    started("g1"),
    start("g1", "before"),
    words("before", "Let me look."),
    start("g1", "after"),
    words("after", "Here it is."),
    finished("g1"),
  ]);
  const read = [bot("stored", "Here it is.")];
  expect(settle(ended, { read, afterEnd: true })).toEqual([]);
  // Read before the end was heard, words alone are not enough, and one reply of two by its id isn't either.
  expect(settle(ended, { read, afterEnd: false })).toEqual(ended);
  expect(
    settle(ended, { read: [bot("after", "Here it is.")], afterEnd: false }),
  ).toEqual(ended);
});

test("a run that wrote no words goes at once, a run still writing stays, and a failure stays", () => {
  const quiet = play([started("q1"), finished("q1")]);
  expect(settle(quiet, { read: [], afterEnd: false })).toEqual([]);
  const writing = play([started("q2"), start("q2", "qm"), words("qm", "Hi")]);
  expect(settle(writing, { read: [], afterEnd: true })).toEqual(writing);
  const failure = play([started("q3"), failed("q3")]);
  expect(settle(failure, { read: [], afterEnd: true })).toEqual(failure);
});

test("a run the screen was drawing that ended while the socket was away stays; an old one the replay ended goes", () => {
  const replayed = play([
    started("old"),
    start("old", "om"),
    words("om", "Long ago."),
    finished("old"),
    started("watched"),
    start("watched", "wm2"),
    words("wm2", "Read while it came."),
    finished("watched"),
    started("now"),
  ]);
  expect(
    caughtUp(replayed, new Set(["watched"])).map((held) => held.id),
  ).toEqual(["watched", "now"]);
  expect(caughtUp(replayed).map((held) => held.id)).toEqual(["now"]);
});
