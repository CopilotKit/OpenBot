import { describe, expect, test } from "bun:test";
import type { ActivityMessage, ToolCall } from "@ag-ui/core";
import { NOT_SHOWN, NOT_SHOWN_TAIL } from "@openbot/shared/component-markers";
import { NOT_DRAWN } from "@openbot/shared/tool-steps";
import {
  drewOnScreen,
  makeArtifactAsks,
} from "@/components/channels/drawn-answers";
import type { TranscriptItem } from "@/components/channels/tool-activity";
import { GALLERY as ACTIVITY } from "@/components/gallery/activity";
import { GALLERY as CARDS } from "@/components/gallery/cards";
import { GALLERY as CHARTS } from "@/components/gallery/charts";
import { GALLERY as DECISIONS } from "@/components/gallery/decisions";
import { GALLERY as FORM } from "@/components/gallery/form";
import { GALLERY as QUOTE } from "@/components/gallery/quote";
import { GALLERY as TABLE } from "@/components/gallery/table";
import { wrongArguments } from "@/lib/copilot/gallery-tools";

/**
 * Which answers in a conversation a Bot drew, and what "Make this an artifact" asks for each.
 *
 * Against what the app really writes: every component this build ships answers its call in its own
 * words once it is on screen (`gallery-tools.tsx`), a Playground component in the default ones
 * (`sandboxed-tools.tsx`), a refused one with `NOT_SHOWN`, and a decision with the person's choice.
 * Only the ones that drew are drawn answers. The interfaces are shaped as the runtime delivers them.
 */

const SHIPPED = [
  ...ACTIVITY,
  ...CARDS,
  ...CHARTS,
  ...DECISIONS,
  ...FORM,
  ...QUOTE,
  ...TABLE,
];
/** What `GrantedTool` and `SandboxedTool` answer when a component is on screen. */
const ON_SCREEN = "It is now on screen for the person.";

const call = (id: string, name: string, args: object = {}): ToolCall => ({
  id,
  type: "function",
  function: { name, arguments: JSON.stringify(args) },
});
const tool = (
  id: string,
  name: string,
  result: string | undefined,
  args: object = {},
): TranscriptItem => ({
  kind: "tool",
  id,
  toolCall: call(id, name, args),
  ...(result === undefined ? {} : { result }),
});
const activity = (
  id: string,
  activityType: string,
  content: Record<string, unknown>,
): TranscriptItem => ({
  kind: "activity",
  id,
  message: { id, role: "activity", activityType, content } as ActivityMessage,
});
const surface = (id: string, components: object[]) =>
  activity(id, "generative-ui-surface", {
    surfaceId: id,
    status: "ready",
    operations: [
      { version: "1.0", createSurface: { surfaceId: id } },
      { version: "1.0", updateComponents: { surfaceId: id, components } },
    ],
  });

describe("what counts as drawn", () => {
  test("every shipped component that draws, once it is on screen, and nothing a decision answers", () => {
    const draws = SHIPPED.filter((spec) => spec.kind !== "decision");
    expect(draws.length).toBeGreaterThan(5);
    for (const spec of draws) {
      const said = spec.confirmation ?? ON_SCREEN;
      expect([spec.name, drewOnScreen(said)]).toEqual([spec.name, true]);
      // A frontend tool's answer can arrive JSON-quoted.
      expect(drewOnScreen(JSON.stringify(said))).toBe(true);
      // Refused: the card says so, and there is nothing to keep.
      expect(
        drewOnScreen(
          `${NOT_SHOWN}${spec.title}. That component was switched off for this Bot.${NOT_SHOWN_TAIL}`,
        ),
      ).toBe(false);
      // Called with arguments it doesn't take: told so, and nothing drawn.
      const wrong = wrongArguments(spec, { nonsense: [1, 2, 3] });
      if (wrong) expect(drewOnScreen(wrong)).toBe(false);
    }
    // Called in the same step as other tools: not drawn.
    expect(drewOnScreen(NOT_DRAWN)).toBe(false);
    // A call still on its way has drawn nothing yet.
    expect(drewOnScreen(undefined)).toBe(false);
    // A decision's answer is the person's choice.
    expect(drewOnScreen(JSON.stringify({ choice: "Tuesday" }))).toBe(false);
    expect(drewOnScreen("Tuesday")).toBe(false);
  });

  test("a text answer and an artifact's card are not drawn answers", () => {
    const items: TranscriptItem[] = [
      { kind: "text", id: "a", role: "assistant", text: "Sintra is lovely." },
      tool(
        "create",
        "artifact_create",
        JSON.stringify({
          ok: true,
          artifact: { id: "x", title: "Plan", kind: "document", version: 1 },
        }),
        { title: "Plan" },
      ),
      tool("search", "web_search", "3 results"),
      activity("call", "voice-chat", { startedAt: "2026-12-04T09:00:00Z" }),
    ];
    expect(makeArtifactAsks(items).size).toBe(0);
  });

  test("an interface still being drawn, or one that failed, is not offered", () => {
    expect(
      makeArtifactAsks([
        activity("html", "open-generative-ui", { generating: true }),
        activity("broken", "generative-ui-surface", { status: "error" }),
      ]).size,
    ).toBe(0);
  });
});

describe("what the person asks", () => {
  test("the only drawn answer, with no title to name it by", () => {
    const asks = makeArtifactAsks([
      surface("s", [{ id: "root", component: "Text", text: "Hello there." }]),
    ]);
    expect([...asks]).toEqual([["s", "Make what you drew an artifact."]]);
  });

  test("several, each named by its title where it has one of its own", () => {
    const asks = makeArtifactAsks([
      { kind: "text", id: "q", role: "user", text: "Plan my trip." },
      surface("packing", [
        { id: "root", component: "Column", children: ["t"] },
        { id: "t", component: "Text", text: "Packing list", strong: true },
      ]),
      surface("card", [
        { id: "root", component: "Card", title: "Saturday", child: "x" },
      ]),
      tool(
        "chart",
        "showBarChart",
        "The bar chart is now on screen for the person.",
        {
          title: "Spend by day",
        },
      ),
      activity("html", "open-generative-ui", {
        generating: false,
        html: ['<main><h2 class="t">Train <b>times</b></h2></main>'],
      }),
      tool("plain", "custom_invoice_card", ON_SCREEN, {}),
      tool(
        "again",
        "showBarChart",
        "The bar chart is now on screen for the person.",
        {
          title: "Spend by day",
        },
      ),
    ]);
    expect([...asks]).toEqual([
      ["packing", "Make “Packing list” an artifact."],
      ["card", "Make “Saturday” an artifact."],
      // Two share a title, so each is named by where it is.
      ["chart", "Make the third thing you drew an artifact."],
      ["html", "Make “Train times” an artifact."],
      ["plain", "Make the fifth thing you drew an artifact."],
      ["again", "Make the last thing you drew an artifact."],
    ]);
  });

  test("a long title is cut at a word", () => {
    const asks = makeArtifactAsks([
      tool(
        "c",
        "showLineChart",
        "The line chart is now on screen for the person.",
        {
          title:
            "Weekly active teams across every region since the launch of the new onboarding flow",
        },
      ),
    ]);
    expect(asks.get("c")).toBe(
      "Make “Weekly active teams across every region since the launch of…” an artifact.",
    );
  });
});
