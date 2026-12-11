import { expect, test } from "bun:test";
import {
  inFront,
  nextCursorOf,
  pageHolds,
  pushedDown,
} from "../src/load-pages";

const id = (item: { id: string }) => item.id;
const items = (...ids: string[]) => ids.map((each) => ({ id: each }));

test("the newest page read again goes in front of the older pages, each item once, where the newest page has it", () => {
  // c3 moved to the top with a new message; c9 is still on the older page read before.
  expect(
    inFront(items("c3", "c1", "c2"), items("c3", "c4", "c9"), id).map(id),
  ).toEqual(["c3", "c1", "c2", "c4", "c9"]);
});

test("what the newest page no longer has was pushed down by newer items", () => {
  expect(
    pushedDown(items("c1", "c2", "c3"), items("n1", "c1", "c2"), id).map(id),
  ).toEqual(["c3"]);
});

test("whether a newest page held in the phone has a conversation, and nothing for anything else", () => {
  expect(pageHolds({ items: items("c1", "c2") }, "c2")).toBe(true);
  expect(pageHolds({ items: items("c1") }, "c2")).toBe(false);
  // An infinite query's pages, a single answer, or nothing at all.
  expect(pageHolds({ pages: [{ items: items("c2") }] }, "c2")).toBe(false);
  expect(pageHolds({ conversation: { id: "c2" } }, "c2")).toBe(false);
  expect(pageHolds(undefined, "c2")).toBe(false);
});

test("Load more is offered while the server hands a new cursor, and never for one already read", () => {
  expect(nextCursorOf({ items: [], nextCursor: "c2" }, [undefined])).toBe("c2");
  expect(
    nextCursorOf({ items: [], nextCursor: null }, [undefined]),
  ).toBeUndefined();
  expect(nextCursorOf({ items: [] }, [undefined])).toBeUndefined();
  // A cursor handed back twice ends the list rather than reading the same page forever.
  expect(
    nextCursorOf({ items: [], nextCursor: "c2" }, [undefined, "c2"]),
  ).toBeUndefined();
});
