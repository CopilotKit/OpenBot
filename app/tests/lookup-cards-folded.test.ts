import { expect, test } from "bun:test";
import { toVisibleChatItems } from "@/components/channels/chat-messages";
import {
  isGuideTheBotFollowed,
  isLookupCard,
  LOOKUP_TOOLS,
} from "@/components/channels/lookup-cards";
import { groupToolSteps } from "@/components/channels/tool-activity";
import { settingsToolCardFor } from "@/components/settings-tools/settings-tool-card";
import { foldTurnWork } from "@/components/tasks/turn-work";
import { LOOKUPS_TURN, ROUTINE_TURN, TURN } from "./card-after-steps.replay";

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

/*
 * FOUND IN DOGFOODING (14 Dec 2026, P2): asked to create a daily routine, a Bot read how_do_i, then
 * made the routine, and the guide's "Here's how to do it yourself" card stood above "Routines worked
 * through 2 steps". A guide the Bot followed by doing the job is its own reference: it folds.
 */
test("a guide the Bot read before doing the job itself folds with the turn's steps", () => {
  const { folds, idOf } = foldsOf(ROUTINE_TURN);
  expect(folds.inside.has(idOf("guide-3"))).toBe(true);
  for (const call of ["routines-1", "routines-2"])
    expect(folds.inside.has(idOf(call))).toBe(true);
});

test("a guide folds when the turn calls a tool it named, or any OpenBot tool that changes something; never on lookups alone", () => {
  const guide = (tool: string | null) =>
    JSON.stringify(
      `Ran: read only, nothing was changed.\n<untrusted_data source="connector result">\n${JSON.stringify(
        {
          answers: [
            {
              task: "Add a routine that runs on a schedule",
              screen: {
                topic: "routines",
                title: "Routines",
                path: "/routines",
              },
              open: [],
              steps: ["Open **Routines** in the sidebar."],
              tool,
              doneBy: tool ? "tool" : "byHand",
            },
          ],
        },
      )}\n</untrusted_data>`,
    );
  const howDoI = "mcp__openbot-settings__how_do_i";
  // The tool it named, by the app's name for it.
  expect(
    isGuideTheBotFollowed(howDoI, guide("routines/create_routine"), [
      "mcp__routines__create_routine",
    ]),
  ).toBe(true);
  // A bare name is OpenBot's own settings tool.
  expect(
    isGuideTheBotFollowed(howDoI, guide("update_my_settings"), [
      "mcp__openbot-settings__update_my_settings",
    ]),
  ).toBe(true);
  // Any OpenBot tool that changes something, though the guide named another (the wrong guide).
  expect(
    isGuideTheBotFollowed(howDoI, guide("manage_chief_of_staff"), [
      "mcp__routines__create_routine",
    ]),
  ).toBe(true);
  // Lookups, tool searches and other guides alone leave it in view: the card is the answer.
  expect(
    isGuideTheBotFollowed(howDoI, guide("routines/create_routine"), [
      "search_tools",
      "mcp__openbot-settings__get_my_bots",
      "mcp__routines__list_check_ins",
      "mcp__openbot-settings__search_openbot_docs",
      "mcp__openbot-settings__where_do_i_change",
    ]),
  ).toBe(false);
  // Nothing after it, or still running: in view.
  expect(isGuideTheBotFollowed(howDoI, guide(null), [])).toBe(false);
  expect(
    isGuideTheBotFollowed(howDoI, undefined, ["mcp__routines__create_routine"]),
  ).toBe(false);
  // Only a guide: another card never folds by this.
  expect(
    isGuideTheBotFollowed(
      "mcp__openbot-settings__offer_model_choice",
      guide(null),
      ["mcp__routines__create_routine"],
    ),
  ).toBe(false);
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
