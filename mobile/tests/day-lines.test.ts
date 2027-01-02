import { expect, test } from "bun:test";
import { dayLines, PAUSE_MS } from "../src/day-lines";

/**
 * THE DAY AND TIME GO OVER THE FIRST MESSAGE AND AFTER A PAUSE, NEVER WHERE A TIME FIRST BECOMES KNOWN. Staging 348
 * (1 Jan 2027): after Hand back, a job's thread drew "Today" between the Bot's steps and its answer, all written that
 * day: the rows above the answer had no time, and the first timed one under them was taken for a new day. Oldest
 * first, as the conversation reads them (mobile/app/conversation.tsx `rowsOf`); the web app keeps the same rule
 * (app/tests/message-tools.test.tsx, "a job's thread carried on after Hand back").
 */
const at = (minutes: number) =>
  new Date(Date.UTC(2027, 0, 1, 9, 0) + minutes * 60_000).toISOString();

test("a job's thread carried on after Hand back: rows with no time, then the answer timed, draw no line over the answer", () => {
  expect([
    ...dayLines([
      { id: "brief" },
      { id: "step", createdAt: null },
      { id: "answer", createdAt: at(1) },
    ]),
  ]).toEqual([]);
});

test("the same thread read with every time: one line, over its first message", () => {
  expect([
    ...dayLines([
      { id: "brief", createdAt: at(0) },
      { id: "step", createdAt: at(0) },
      { id: "answer", createdAt: at(1) },
    ]),
  ]).toEqual(["brief"]);
});

test("a pause after a known time still draws its line, even after rows with no time above", () => {
  const later = PAUSE_MS / 60_000 + 1;
  expect([
    ...dayLines([
      { id: "old" },
      { id: "morning", createdAt: at(0) },
      { id: "afternoon", createdAt: at(later) },
    ]),
  ]).toEqual(["afternoon"]);
});
