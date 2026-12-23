import { expect, test } from "bun:test";
import { readTurnOrigin } from "./turn-origin";

/*
 * A turn started from the person's reply on an item's page carries that reply on its origin line,
 * so the conversation shows what they wrote (docs/proactivity.md, "Your Tasks list"). A turn from
 * Work on it has none, and reads as it always did.
 */
test("an item origin keeps the person's reply, and reads without one as before", () => {
  expect(
    readTurnOrigin({
      kind: "item",
      itemId: "i1",
      title: "Reply to Dana",
      reply: "Draft a reply",
    }),
  ).toEqual({
    kind: "item",
    itemId: "i1",
    title: "Reply to Dana",
    reply: "Draft a reply",
  });
  expect(
    readTurnOrigin({ kind: "item", itemId: "i1", title: "Reply to Dana" }),
  ).toEqual({ kind: "item", itemId: "i1", title: "Reply to Dana" });
  expect(
    readTurnOrigin({
      kind: "item",
      itemId: "i1",
      title: "Reply to Dana",
      reply: "  ",
    }),
  ).toEqual({ kind: "item", itemId: "i1", title: "Reply to Dana" });
});
