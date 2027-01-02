/**
 * A send the server held for a request (src/dock/held-for.ts): the answer is read as held only when it names a
 * request, and the dock of that conversation alone hears it, every time, so it brings the request forward and says so.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  bringHeldForward,
  type HeldFor,
  heldForSent,
  onHeldHere,
} from "../src/dock/held-for";

// src/release.ts reads the built app's config, which needs a phone: its source is read.
const release = readFileSync(
  join(import.meta.dir, "..", "src", "release.ts"),
  "utf8",
);

test("the phone names request-held, so the server holds a bare yes for it", () => {
  const list = /export const CAPABILITIES[^=]*=\s*\[([^\]]*)\]/.exec(release);
  expect(list?.[1]).toContain('"request-held"');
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
