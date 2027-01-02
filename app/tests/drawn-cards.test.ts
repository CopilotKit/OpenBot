import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Message } from "@ag-ui/core";
import { BOT_ADMIN_SETTINGS_TOOLS } from "@openbot/shared/bot-admin-tools";
import { RESULT_CARD_REF_PREFIX } from "@openbot/shared/connector-results";
import { toVisibleChatItems } from "@/components/channels/chat-messages";
import { isLookupCard } from "@/components/channels/lookup-cards";
import { groupToolSteps } from "@/components/channels/tool-activity";
import {
  cardedToolRefs,
  LICENCE_CARDED_TOOLS,
  ROUTINES_TOOLS_WITH_APPROVAL_BODIES,
  SETTINGS_TOOLS_WITH_APPROVAL_BODIES,
} from "@/components/settings-tools/carded-names";
import {
  drawnSettingsToolRefs,
  settingsToolsWithApprovalBodies,
} from "@/components/settings-tools/settings-tool-card";
import { licenceSettingsToolCards } from "@/components/settings-tools/settings-tool-cards-licence";
import { routinesApprovalBodies } from "@/components/settings-tools/settings-tool-cards-routines";
import { foldTurnWork } from "@/components/tasks/turn-work";
import {
  DRAWN_CARDS_PROP,
  DRAWN_TOOL_CARDS,
  drawnCards,
  REDESIGN_SETTINGS_TOOLS,
} from "@/lib/copilot/drawn-cards";
import { runProperties } from "@/lib/copilot/provider";
import { runPropertiesWhereNothingMoreIsOffered } from "./drawn-cards-everywhere";

/** The license's own tools, which the server offers only where OpenBot has a license of its own. */
const LICENCE_CARDS = Object.keys(licenceSettingsToolCards).map(
  (tool) => `openbot-settings/${tool}`,
);
const NOWHERE = { botAdmin: false, licence: false, redesign: false };
const EVERYWHERE = { botAdmin: true, licence: true, redesign: true };

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * THE APP SAYS WHICH CARDS IT DRAWS, AND EVERY ONE IT NAMES IS IN VIEW.
 *
 * A Bot is told of a card only where the person's app declares it draws that card (the server says
 * so on the result). FOUND IN DOGFOODING (OpenBot Cloud, 1.2.14): the add card, with Connect
 * and allow in it, was folded into the closed "worked through 1 step" line, and the Bot sent the
 * person to it; they asked "Where's the card?". So the declaration is held to two things: every card
 * the app registers is declared, and every card it declares stays in view once its turn has answered.
 */

const SRC = join(import.meta.dir, "..", "src");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry) ? [path] : [];
  });
}

/**
 * Every name a card is registered under with `useRenderTool`, as written: a string, or the constant
 * that holds it. Claude Code's own tools (`coding-tools.tsx`) are a coding harness's, answered by the
 * harness itself, and a Bot's plan (`plan-tool.tsx`) folds with the work by design; neither speaks
 * of OpenBot's cards.
 */
function registeredNames(): string[] {
  return sources(SRC)
    .filter(
      (path) =>
        !path.endsWith("coding-tools.tsx") && !path.endsWith("plan-tool.tsx"),
    )
    .flatMap((path) =>
      [
        ...readFileSync(path, "utf8").matchAll(
          /useRenderTool\(\{\s*name:\s*([A-Za-z_"][\w"]*)/g,
        ),
      ].map((match) => match[1] ?? ""),
    );
}

test("every card the app registers is one it declares", () => {
  const declaration = readFileSync(
    join(SRC, "lib", "copilot", "drawn-cards.ts"),
    "utf8",
  );
  const missing = registeredNames().filter((name) =>
    name.startsWith('"')
      ? !DRAWN_TOOL_CARDS.includes(name.slice(1, -1))
      : !declaration.includes(name),
  );
  expect(missing).toEqual([]);
});

/*
 * The run declares the settings and Routines cards by name without loading them (carded-names.ts), so
 * the signed-in layout that starts every run doesn't bring every card and chart into every page. The
 * names are held here to the cards the app registers, in order: a card added without its name there
 * would be drawn and never declared, and a name left after its card went would be declared and never
 * drawn.
 */
test("the names a run declares without loading the cards are the cards the app draws", () => {
  expect(cardedToolRefs()).toEqual(drawnSettingsToolRefs());
  expect(LICENCE_CARDED_TOOLS).toEqual(Object.keys(licenceSettingsToolCards));
  // And an approval card waits for a tool's own body exactly where the tool has one.
  expect([...SETTINGS_TOOLS_WITH_APPROVAL_BODIES]).toEqual(
    settingsToolsWithApprovalBodies(),
  );
  expect([...ROUTINES_TOOLS_WITH_APPROVAL_BODIES]).toEqual(
    Object.keys(routinesApprovalBodies),
  );
});

test("every run declares the cards, the app-access card and the settings cards among them", () => {
  for (const offered of [NOWHERE, EVERYWHERE]) {
    const props = runProperties("Europe/London", offered);
    const declared = props[DRAWN_CARDS_PROP] as ReturnType<typeof drawnCards>;
    expect(declared.appAccess).toBe(true);
    expect(declared.tools).toContain("openbot-settings/add_custom_mcp");
    expect(declared.tools).toContain("show_app_access");
    // And without a time zone too.
    expect(runProperties(undefined, offered)[DRAWN_CARDS_PROP]).toEqual(
      declared,
    );
  }
});

/**
 * WHERE NOTHING MORE IS OFFERED, A RUN CARRIES EVERY CARD OF A TOOL OFFERED TO EVERYONE, AND NO OTHER.
 *
 * FOUND IN THE END-TO-END TEST (17 Dec 2026, a stock langchain agent in an organization without Bot
 * Admin): every run declared Bot Admin's 20 cards too, and each message to the Bot grew by 788 bytes.
 * And again on 22 Dec 2026, by 68, for the license's two cards on an OpenBot with no license of its own.
 * A card of a group offered only in some places goes in `ONLY_WHERE_OFFERED` (drawn-cards.ts).
 *
 * The expected declaration is read from the cards the app draws, less each such group
 * (`drawn-cards-everywhere.ts`), not from a recording: a recording of main's names went red on every
 * new card for a tool offered to everyone (three on 31 Dec 2026), and was re-recorded by the change
 * that added a card, which is how the license's two slipped past it. Byte for byte, so a new property,
 * a renamed one or a reordered list fails here too.
 */
test("with no Bot Admin, no license of its own and the old design, a run's forwardedProps carry only the cards offered to everyone, byte for byte", () => {
  expect(JSON.stringify(runProperties("UTC", NOWHERE))).toBe(
    JSON.stringify(runPropertiesWhereNothingMoreIsOffered("UTC")),
  );
});

test("where Bot Admin is on, a run declares the card of every Bot Admin tool, and nowhere else", () => {
  const on = drawnCards({ ...NOWHERE, botAdmin: true }).tools;
  const off = drawnCards(NOWHERE).tools;
  const botAdmin = BOT_ADMIN_SETTINGS_TOOLS.map(
    (tool) => `openbot-settings/${tool}`,
  );
  // Every Bot Admin tool has a card here, so its result is never told no card is shown.
  expect(botAdmin.filter((ref) => !on.includes(ref))).toEqual([]);
  expect(off.filter((ref) => botAdmin.includes(ref))).toEqual([]);
  // And nothing else differs: the rest, in the same order.
  expect(on.filter((ref) => !botAdmin.includes(ref))).toEqual(off);
});

test("where OpenBot has a license of its own, a run declares both of its cards, and nowhere else", () => {
  const props = runProperties("UTC", { ...NOWHERE, licence: true });
  const on = (props[DRAWN_CARDS_PROP] as ReturnType<typeof drawnCards>).tools;
  const off = drawnCards(NOWHERE).tools;
  expect(on.filter((ref) => LICENCE_CARDS.includes(ref))).toEqual(
    LICENCE_CARDS,
  );
  // And nothing else differs: the rest, in the same order.
  expect(on.filter((ref) => !LICENCE_CARDS.includes(ref))).toEqual(off);
});

test("where the new design is on, a run declares arranging the Bot rail and finding connectors, and nowhere else", () => {
  const on = drawnCards({ ...NOWHERE, redesign: true }).tools;
  const off = drawnCards(NOWHERE).tools;
  const redesign = [...REDESIGN_SETTINGS_TOOLS].map(
    (tool) => `openbot-settings/${tool}`,
  );
  expect(redesign).toContain("openbot-settings/arrange_my_bots");
  for (const ref of redesign) {
    expect(on).toContain(ref);
    expect(off).not.toContain(ref);
  }
  // And nothing else differs: the rest, in the same order.
  expect(on.filter((ref) => !redesign.includes(ref))).toEqual(off);
});

/** The name a call reaches the transcript under: a ref's server and tool, as an MCP tool's are. */
const callName = (declared: string) =>
  declared.includes("/")
    ? `mcp__${declared.slice(0, declared.indexOf("/"))}__${declared.slice(declared.indexOf("/") + 1)}`
    : declared;

describe("a card the app declares", () => {
  const isDrawn = (name: string) => DRAWN_TOOL_CARDS.includes(name);
  /*
   * A kind of app answer (`result/events`) is no tool: its card is drawn under whichever app's call
   * answered with it, folded line or not (`app-answer-cards.test.tsx` holds it in view).
   */
  test.each(
    drawnCards(EVERYWHERE).tools.filter(
      (declared) => !declared.startsWith(RESULT_CARD_REF_PREFIX),
    ),
  )(
    "%s stays in view once its turn has answered, or folds if it is a lookup",
    (declared) => {
      const turn: Message[] = [
        { id: "ask", role: "user", content: "Do it." },
        {
          id: "bot-1",
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "call-1",
              type: "function",
              function: { name: callName(declared), arguments: "{}" },
            },
          ],
        },
        { id: "result-1", role: "tool", toolCallId: "call-1", content: "{}" },
        { id: "bot-2", role: "assistant", content: "It's on the card." },
      ];
      const items = groupToolSteps(toVisibleChatItems(turn), isDrawn);
      const row = items.find(
        (item) =>
          (item.kind === "tool" && item.toolCall.id === "call-1") ||
          (item.kind === "tools" &&
            item.steps.some((step) => step.toolCall.id === "call-1")),
      );
      // A card is a row of its own, never a line in a run of plain lines.
      expect(row?.kind).toBe("tool");
      const folds = foldTurnWork(items, false, new Set(), "conversation");
      /*
       * But a lookup the Bot did for itself (`isLookupCard`: its Bots, OpenBot's docs) is a step, and
       * folds with the work, its card opening from the line: its answer is information for the
       * Bot's reply and never says a card is in front of the person (found in dogfooding, 12 Dec
       * 2026: "Your Bots" and two docs cards stood in a reply as if they were the answer).
       */
      const lookup = isLookupCard(callName(declared), "{}");
      expect(row && folds.inside.has(row.id)).toBe(lookup);
    },
  );
});
