import { expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { toVisibleChatItems } from "@/components/channels/chat-messages";
import {
  arrivedAsOneSend,
  shouldGlideOnSend,
} from "@/components/channels/chat-transcript";

/**
 * The viewport glides for a beat when the person sends something, so the eye can follow their
 * message up to where it anchors. It must never glide for history: that animated the jump to the
 * bottom while a channel opened, which is the one moment nothing should be seen moving.
 *
 * A send is one turn of the person's own arriving: their words, and the files sent with them.
 * History arrives as turns, or with the Bot's rows: the stored thread merged in after the restore
 * gate lifts, a late voice card, a roster re-read. That never glides.
 */

test("no glide while restoring", () => {
  expect(
    shouldGlideOnSend({
      previous: "a",
      next: "b",
      restoring: true,
      reducedMotion: false,
      oneSend: true,
    }),
  ).toBe(false);
});

test("no glide for the first id after restore", () => {
  expect(
    shouldGlideOnSend({
      previous: null,
      next: "b",
      restoring: false,
      reducedMotion: false,
      oneSend: true,
    }),
  ).toBe(false);
});

test("glide when a new message is sent", () => {
  expect(
    shouldGlideOnSend({
      previous: "a",
      next: "b",
      restoring: false,
      reducedMotion: false,
      oneSend: true,
    }),
  ).toBe(true);
});

test("no glide when nothing changed", () => {
  expect(
    shouldGlideOnSend({
      previous: "a",
      next: "a",
      restoring: false,
      reducedMotion: false,
      oneSend: false,
    }),
  ).toBe(false);
});

test("no glide under reduced motion", () => {
  expect(
    shouldGlideOnSend({
      previous: "a",
      next: "b",
      restoring: false,
      reducedMotion: true,
      oneSend: true,
    }),
  ).toBe(false);
});

test("no glide when a new id arrived with history", () => {
  expect(
    shouldGlideOnSend({
      previous: "a",
      next: "b",
      restoring: false,
      reducedMotion: false,
      oneSend: false,
    }),
  ).toBe(false);
});

/* What arrived, as the transcript draws it: rows built from messages the way a channel holds them. */
function rows(...messages: Message[]) {
  return toVisibleChatItems(messages);
}

function said(id: string, text: string): Message {
  return { id, role: "user", content: text };
}

function answered(id: string, text: string): Message {
  return { id, role: "assistant", content: text };
}

function sentWithFile(id: string, text: string): Message {
  return {
    id,
    role: "user",
    content: [
      {
        type: "image",
        source: { type: "url", value: "/api/attachments/att-1" },
      },
      { type: "text", text },
    ],
  } as unknown as Message;
}

test("words sent alone are one send", () => {
  expect(arrivedAsOneSend(rows(said("u2", "what about March?")))).toBe(true);
});

test("a file sent with words is one send, though it is two rows", () => {
  const arrived = rows(sentWithFile("u2", "here is the chart"));
  expect(arrived.map((row) => row.kind)).toEqual(["attachments", "text"]);
  expect(arrivedAsOneSend(arrived)).toBe(true);
});

test("a file sent alone is one send", () => {
  const fileOnly = {
    id: "u2",
    role: "user",
    content: [
      {
        type: "image",
        source: { type: "url", value: "/api/attachments/att-1" },
      },
    ],
  } as unknown as Message;
  expect(arrivedAsOneSend(rows(fileOnly))).toBe(true);
});

test("several turns at once are history", () => {
  expect(
    arrivedAsOneSend(
      rows(
        said("u2", "three"),
        answered("a2", "four"),
        said("u3", "five"),
        answered("a3", "six"),
      ),
    ),
  ).toBe(false);
});

test("two of the person's turns at once are history", () => {
  expect(arrivedAsOneSend(rows(said("u2", "one"), said("u3", "two")))).toBe(
    false,
  );
});

test("a turn arriving with its answer is history", () => {
  expect(
    arrivedAsOneSend(rows(said("u2", "three"), answered("a2", "four"))),
  ).toBe(false);
});

test("the Bot's words alone are not a send", () => {
  expect(arrivedAsOneSend(rows(answered("a2", "four")))).toBe(false);
});

test("nothing arriving is not a send", () => {
  expect(arrivedAsOneSend([])).toBe(false);
});
