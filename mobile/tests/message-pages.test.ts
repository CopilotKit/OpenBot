/**
 * A conversation's messages in pages (../src/message-pages.ts): the newest page, read again as the conversation moves,
 * and the older pages read once each, joined with nothing missing where they meet and nothing drawn twice.
 */
import { expect, test } from "bun:test";
import type { ConversationMessage } from "../src/api/generated/model";
import { joined, moved, pushedOut, type Seam } from "../src/message-pages";

const message = (id: string): ConversationMessage => ({
  id,
  role: "person",
  personId: "p1",
  botId: null,
  text: id,
  status: "completed",
  createdAt: null,
});
/** Messages by id, newest first, as the API lists them. */
const messages = (...ids: string[]) => ids.map(message);
const ids = (list: readonly ConversationMessage[]) =>
  list.map((item) => item.id);

test("what a later newest page no longer holds was pushed out of it, newest first", () => {
  const before = messages("m5", "m4", "m3");
  expect(ids(pushedOut(before, messages("m7", "m6", "m5")))).toEqual([
    "m4",
    "m3",
  ]);
  expect(pushedOut(before, before)).toEqual([]);
});

test("the seam carries what each newer page pushed out, in front of what it carried already", () => {
  const first: Seam = {
    key: "c1",
    newest: messages("m5", "m4", "m3"),
    carried: [],
  };
  const second = moved(first, messages("m6", "m5", "m4"));
  expect(ids(second.carried)).toEqual(["m3"]);
  const third = moved(second, messages("m8", "m7", "m6"));
  expect(ids(third.carried)).toEqual(["m5", "m4", "m3"]);
  // The same page read again moves nothing.
  expect(moved(third, third.newest)).toBe(third);
});

test("the conversation joins the newest page, what it pushed out, and the older pages, each message once", () => {
  const older = [{ messages: messages("m2", "m1") }];
  expect(
    ids(joined(messages("m8", "m7", "m6"), messages("m5", "m4", "m3"), older)),
  ).toEqual(["m8", "m7", "m6", "m5", "m4", "m3", "m2", "m1"]);
  // A message in more than one is drawn where it comes first, as the newest read of it.
  const newer = { ...message("m3"), text: "edited" };
  const both = joined([newer], messages("m3", "m2"), [
    { messages: messages("m2", "m1") },
  ]);
  expect(ids(both)).toEqual(["m3", "m2", "m1"]);
  expect(both[0]).toBe(newer);
});

test("with no older pages, the conversation is the newest page itself", () => {
  const newest = messages("m2", "m1");
  expect(joined(newest, [], [])).toBe(newest);
});

test("older pages read once stay joined to the newest page however far it moves", () => {
  // The whole conversation, newest first, and a newest page of three, read as it grows.
  const all = (newestId: number) =>
    Array.from({ length: newestId }, (_, at) => `m${newestId - at}`);
  const page = (newestId: number) => messages(...all(newestId).slice(0, 3));
  // The older pages began from the newest page when it ended at m8: two pages of two.
  let seam: Seam = { key: "c1", newest: page(10), carried: [] };
  const older = [
    { messages: messages("m7", "m6") },
    { messages: messages("m5", "m4") },
  ];
  for (const newestId of [11, 12, 15, 16]) {
    seam = moved(seam, page(newestId));
    const drawn = ids(joined(seam.newest, seam.carried, older));
    expect(drawn).toEqual(all(newestId).slice(0, drawn.length));
  }
});
