/**
 * THE PAGE HOLDS "YES" BY THE SERVER'S OWN RULE (`heldOnThePage`, lib/requests/held-for.ts; the
 * server's requests/held-send.ts): words that only agree, nothing else on the message, while a request
 * still open waits on the person in this conversation. The one not saved for Later first, as the
 * server picks. Pinned against what the dock really lists, closed rows beside an open one included
 * (staging, 1 Jan 2027: two "Closed when the conversation went on" questions next to an approval).
 */
import { expect, test } from "bun:test";
import { heldOnThePage } from "../src/lib/requests/held-for";

const HERE = "conv-1";
const row = (
  id: string,
  over: Partial<{
    kind: string;
    conversationId: string | null;
    state: string;
    later: unknown;
  }> = {},
) => ({
  id,
  kind: "question",
  conversationId: HERE,
  state: "open",
  later: null,
  ...over,
});
const said = (
  text: string,
  more: Partial<{ attachments: unknown[]; commandIds: string[] }> = {},
) => ({
  text,
  attachments: [],
  commandIds: [],
  ...more,
});

test("held for the open request here, never for a closed one beside it, one elsewhere or one put off for Later", () => {
  const dock = [
    row("q-moved", { state: "withdrawn" }),
    row("q-answered", { state: "answered" }),
    row("elsewhere", { conversationId: "conv-2" }),
    row("later", { later: { at: "2026-12-31T10:00:00Z" } }),
    row("settings", { kind: "approval" }),
  ];
  for (const words of ["yes", "Yes!", "ok", "go ahead", "sure."])
    expect(heldOnThePage(said(words), dock, HERE)).toEqual({
      requestId: "settings",
      kind: "approval",
    });
  // Only one put off for Later waits: it is still the one held for, as the server picks.
  expect(heldOnThePage(said("yes"), dock.slice(0, 4), HERE)).toEqual({
    requestId: "later",
    kind: "question",
  });
  // Only closed rows, or requests in other conversations: nothing waits here, so it goes.
  expect(heldOnThePage(said("yes"), dock.slice(0, 3), HERE)).toBeNull();
});

test("a message that says more than yes goes: more words, a file, a skill", () => {
  const dock = [row("settings", { kind: "approval" })];
  expect(heldOnThePage(said("yes, but use EMEA"), dock, HERE)).toBeNull();
  expect(
    heldOnThePage(said("yes", { attachments: [{}] }), dock, HERE),
  ).toBeNull();
  expect(
    heldOnThePage(said("yes", { commandIds: ["skill-1"] }), dock, HERE),
  ).toBeNull();
});
