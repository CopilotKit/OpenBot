import { expect, test } from "bun:test";
import { toVisibleChatItems } from "@/components/channels/chat-messages";
import { isLookupCard, LOOKUP_TOOLS } from "@/components/channels/lookup-cards";
import { groupToolSteps } from "@/components/channels/tool-activity";
import { settingsToolCardFor } from "@/components/settings-tools/settings-tool-card";
import { foldTurnWork } from "@/components/tasks/turn-work";
import { LOOKUPS_TURN, TURN } from "./card-after-steps.replay";

/**
 * A LOOKUP THE BOT DID FOR ITSELF FOLDS WITH ITS STEPS; A CARD IT SHOWED THE PERSON STAYS IN VIEW.
 *
 * Found in dogfooding (12 Dec 2026), from the reporter's own thread: asked "So it only works on
 * GrokBot?", a Grok Bot read the person's Bots and searched OpenBot's docs twice before answering,
 * and those cards stood outside "Worked through 2 steps", as if they were the answer. Read here
 * through the transcript's own steps (`toVisibleChatItems`, `groupToolSteps`, `foldTurnWork`), the
 * way a conversation draws a finished turn; card-after-steps-layout.test.tsx holds the same turn in
 * a real browser.
 */

/** Every tool the app draws as a card of its own in these turns: OpenBot's settings tools. */
const isDrawn = (name: string) => name.startsWith("mcp__openbot-settings__");

function foldsOf(messages: typeof TURN) {
  const items = groupToolSteps(toVisibleChatItems(messages), isDrawn);
  const folds = foldTurnWork(items, false, new Set(), "conversation");
  const idOf = (callId: string) =>
    items.find(
      (item) =>
        (item.kind === "tool" && item.toolCall.id === callId) ||
        (item.kind === "tools" &&
          item.steps.some((step) => step.toolCall.id === callId)),
    )?.id ?? "";
  return { folds, idOf };
}

test("a turn's lookups fold with its steps, and the guide it showed and its answer stay in view", () => {
  const { folds, idOf } = foldsOf(LOOKUPS_TURN);
  // The Bots it read and both docs searches are inside the turn's one line, with the tool searches.
  for (const call of ["look-1", "bots-1", "docs-1", "docs-2"])
    expect(folds.inside.has(idOf(call))).toBe(true);
  // The guide it drew for the person is not.
  expect(folds.inside.has(idOf("guide-2"))).toBe(false);
  // One line, drawn where the first step was.
  expect(folds.at.size).toBe(1);
  expect([...folds.at.keys()]).toEqual([idOf("look-1")]);
});

test("a guide the Bot drew to answer still stands in view, as before", () => {
  const { folds, idOf } = foldsOf(TURN);
  expect(folds.inside.has(idOf("look-1"))).toBe(true);
  expect(folds.inside.has(idOf("guide-1"))).toBe(false);
});

test("which OpenBot cards are lookups: its data tools, never a card made to show the person", () => {
  const read = JSON.stringify(
    'Ran: read only, nothing was changed. 7 items came back.\n<untrusted_data source="connector result">\n{"bots":[]}\n</untrusted_data>',
  );
  // Every lookup named is a card the app draws, so a renamed tool can't drop out unseen.
  for (const tool of LOOKUP_TOOLS) {
    const name =
      tool === "list_check_ins"
        ? `mcp__routines__${tool}`
        : `mcp__openbot-settings__${tool}`;
    expect(settingsToolCardFor(name)).not.toBeNull();
    expect(isLookupCard(name, read)).toBe(true);
  }
  // Cards made to show the person something, though their call only reads, stay in view.
  for (const tool of [
    "how_do_i",
    "where_do_i_change",
    "offer_model_choice",
    "get_usage",
    "manage_my_connections",
  ])
    expect(isLookupCard(`mcp__openbot-settings__${tool}`, read)).toBe(false);
  // A call still under way is not yet a step.
  expect(isLookupCard("mcp__openbot-settings__get_my_bots", undefined)).toBe(
    false,
  );
  // Another app's read is a plain line already, folded by groupToolSteps, never a card.
  expect(isLookupCard("mcp__composio-gmail__GMAIL_FETCH_EMAILS", read)).toBe(
    false,
  );
});
