import { expect, test } from "bun:test";
import { nextCursorOf } from "../src/use-load-pages";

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
