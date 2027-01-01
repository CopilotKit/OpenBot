/**
 * A send the server held for a request (src/dock/held-for.ts): the answer is read as held only when it names a
 * request, and the dock of that conversation alone hears it, every time, so it brings the request forward and says so.
 */
import { expect, test } from "bun:test";
import { CAPABILITIES } from "../src/release";
import {
  bringHeldForward,
  type HeldFor,
  heldForSent,
  onHeldHere,
} from "../src/dock/held-for";

test("the phone names request-held, so the server holds a bare yes for it", () => {
  expect(CAPABILITIES).toContain("request-held");
});

test("an answer is held only when it names the request it was held for", () => {
  expect(
    heldForSent({ heldFor: { requestId: "drafts", kind: "question" } }),
  ).toEqual({ requestId: "drafts", kind: "question" });
  expect(heldForSent({ heldFor: { requestId: "" } })).toBeNull();
  expect(heldForSent({})).toBeNull();
  expect(heldForSent(undefined)).toBeNull();
});

test("each held message reaches that conversation's dock, every time, and no other", () => {
  const here: HeldFor[] = [];
  const elsewhere: HeldFor[] = [];
  const stopHere = onHeldHere("conv-here", (held) => here.push(held));
  const stopElsewhere = onHeldHere("conv-else", (held) => elsewhere.push(held));
  const held = { requestId: "invite", kind: "approval" };
  bringHeldForward("conv-here", held);
  bringHeldForward("conv-here", held);
  expect(here).toEqual([held, held]);
  expect(elsewhere).toEqual([]);
  stopHere();
  bringHeldForward("conv-here", held);
  expect(here).toHaveLength(2);
  stopElsewhere();
});
