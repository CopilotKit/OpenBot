import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Message } from "@ag-ui/core";
import { toVisibleChatItems } from "@/components/channels/chat-messages";
import { isLookupCard } from "@/components/channels/lookup-cards";
import { groupToolSteps } from "@/components/channels/tool-activity";
import { foldTurnWork } from "@/components/tasks/turn-work";
import {
  DRAWN_CARDS_PROP,
  DRAWN_TOOL_CARDS,
  drawnCards,
} from "@/lib/copilot/drawn-cards";
import { runProperties } from "@/lib/copilot/provider";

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

test("every run declares the cards, the app-access card and the settings cards among them", () => {
  const props = runProperties("Europe/London");
  const declared = props[DRAWN_CARDS_PROP] as ReturnType<typeof drawnCards>;
  expect(declared.appAccess).toBe(true);
  expect(declared.tools).toContain("openbot-settings/add_custom_mcp");
  expect(declared.tools).toContain("show_app_access");
  // And without a time zone too.
  expect(runProperties(undefined)[DRAWN_CARDS_PROP]).toEqual(declared);
});

/** The name a call reaches the transcript under: a ref's server and tool, as an MCP tool's are. */
const callName = (declared: string) =>
  declared.includes("/")
    ? `mcp__${declared.slice(0, declared.indexOf("/"))}__${declared.slice(declared.indexOf("/") + 1)}`
    : declared;

describe("a card the app declares", () => {
  const isDrawn = (name: string) => DRAWN_TOOL_CARDS.includes(name);
  test.each(drawnCards().tools)(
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
