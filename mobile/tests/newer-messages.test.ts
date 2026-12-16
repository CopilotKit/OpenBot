/**
 * A conversation brought up to date with only what was said since (../src/message-pages.ts): asked after the newest
 * message that stands as it will stay, merged by id, and read whole again where the answer can't be trusted to be all.
 */
import { expect, test } from "bun:test";
import type { ConversationMessage } from "../src/api/generated/model";
import { newestSettled, withNewer } from "../src/message-pages";

const message = (
  id: string,
  status = "completed",
  text = id,
): ConversationMessage => ({
  id,
  role: "assistant",
  personId: null,
  botId: "b1",
  text,
  status,
  createdAt: null,
});
const ids = (list: readonly ConversationMessage[]) =>
  list.map((item) => item.id);

test("what is new is asked for after the newest message that stands as it will stay", () => {
  expect(
    newestSettled([message("m3", "running"), message("m2"), message("m1")]),
  ).toBe("m2");
  expect(newestSettled([message("m2", "failed"), message("m1")])).toBe("m2");
  expect(newestSettled([message("m1", "running")])).toBeUndefined();
  expect(newestSettled([])).toBeUndefined();
});

test("a reply still being written under newer messages is read again with them", () => {
  // A shared conversation: one Bot works while people go on talking under it.
  expect(
    newestSettled([
      message("m4"),
      message("m3", "queued"),
      message("m2", "running"),
      message("m1"),
    ]),
  ).toBe("m1");
  expect(
    newestSettled([message("m3"), message("m2", "waiting"), message("m1")]),
  ).toBe("m1");
  // Nothing settled below the oldest open one: the newest page whole.
  expect(newestSettled([message("m2"), message("m1", "running")])).toBe(
    undefined,
  );
});

test("an answer of only what is new goes in front of what was held, in order", () => {
  const held = [message("m3"), message("m2"), message("m1")];
  const merged = withNewer(held, "m3", {
    messages: [message("m5"), message("m4")],
    nextCursor: null,
  });
  expect(merged.kind).toBe("newer");
  if (merged.kind === "newer")
    expect(ids(merged.messages)).toEqual(["m5", "m4", "m3", "m2", "m1"]);
});

test("nothing new keeps what was held as it is", () => {
  const held = [message("m2"), message("m1")];
  const merged = withNewer(held, "m2", { messages: [], nextCursor: null });
  expect(merged).toEqual({ kind: "newer", messages: held });
});

test("a reply still being written is replaced by the answer's copy, and drawn once", () => {
  const held = [message("m4", "running", "Work"), message("m3"), message("m2")];
  const merged = withNewer(held, "m3", {
    messages: [message("m5"), message("m4", "completed", "Working on it.")],
    nextCursor: null,
  });
  expect(merged.kind).toBe("newer");
  if (merged.kind === "newer") {
    expect(ids(merged.messages)).toEqual(["m5", "m4", "m3", "m2"]);
    expect(merged.messages[1]?.text).toBe("Working on it.");
  }
});

test("an OpenBot that doesn't know after answers the newest page, which is taken as it is", () => {
  const held = [message("m3"), message("m2"), message("m1")];
  expect(
    withNewer(held, "m3", {
      messages: [message("m4"), message("m3"), message("m2")],
      nextCursor: "older",
    }),
  ).toEqual({ kind: "page" });
});

test("more new than one answer holds, or an after that isn't held, reads the newest page whole", () => {
  const held = [message("m3"), message("m2")];
  expect(
    withNewer(held, "m3", {
      messages: [message("m60"), message("m59")],
      nextCursor: "more",
    }),
  ).toEqual({ kind: "gap" });
  expect(
    withNewer(held, "m9", { messages: [message("m10")], nextCursor: null }),
  ).toEqual({ kind: "gap" });
});
