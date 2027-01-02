/**
 * A held "yes" on the phone says why in the message box, not only to a screen reader (src/dock/held-hint.ts): the line
 * shows for the request the message was held for while it still waits here, the box names it as its accessibility
 * hint, and it goes once the request leaves the list, is saved for Later, or in another conversation.
 */
import { expect, test } from "bun:test";
import { bringHeldForward, onHeldHere } from "../src/dock/held-for";
import { boxHintOf, type HeldHere, heldHintOf } from "../src/dock/held-hint";

const request = (
  id: string,
  kind: string,
  over: Record<string, unknown> = {},
) => ({
  id,
  kind,
  state: "open",
  later: null as unknown,
  ...over,
});

test("a held message shows a line while its request waits here, and the box names the same words", () => {
  let held: HeldHere = null;
  const stop = onHeldHere("conv-here", (one) => {
    held = { conversationId: "conv-here", requestId: one.requestId };
  });
  const waiting = [
    request("invite", "approval"),
    request("drafts", "question"),
  ];
  // Nothing held yet: no line, and the box has no hint.
  expect(heldHintOf(held, "conv-here", waiting)).toBeNull();
  expect(boxHintOf(heldHintOf(held, "conv-here", waiting))).toEqual({});

  bringHeldForward("conv-here", { requestId: "invite", kind: "approval" });
  const words = heldHintOf(held, "conv-here", waiting);
  expect(words?.trim().length ?? 0).toBeGreaterThan(0);
  // The box's hint is the line's words: one reason, seen and heard.
  expect(boxHintOf(words)).toEqual({ accessibilityHint: words ?? "" });

  // Held for the question instead: the line says so, in its own words.
  bringHeldForward("conv-here", { requestId: "drafts", kind: "question" });
  expect(heldHintOf(held, "conv-here", waiting)).not.toBe(words);
  stop();
});

test("the line goes when the request leaves the list, is saved for Later, or in another conversation", () => {
  const held: HeldHere = { conversationId: "conv-here", requestId: "invite" };
  expect(
    heldHintOf(held, "conv-here", [request("invite", "approval")]),
  ).not.toBeNull();
  // Answered, or ended: it is no longer listed.
  expect(heldHintOf(held, "conv-here", [])).toBeNull();
  expect(
    heldHintOf(held, "conv-here", [
      request("invite", "approval", { state: "answered" }),
    ]),
  ).toBeNull();
  // Saved for Later: it is no longer the card above the box.
  expect(
    heldHintOf(held, "conv-here", [
      request("invite", "approval", { later: { at: "2027-01-01T00:00:00Z" } }),
    ]),
  ).toBeNull();
  // Another conversation's box shows nothing.
  expect(
    heldHintOf(held, "conv-else", [request("invite", "approval")]),
  ).toBeNull();
  // Edited, or a message went: nothing is held.
  expect(
    heldHintOf(null, "conv-here", [request("invite", "approval")]),
  ).toBeNull();
});
