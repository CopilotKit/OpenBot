import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { approvalPhrase, ruleTitle } from "@openbot/shared/tool-name";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  CALLS,
  type Call,
  type Scene,
  waitingRequests,
} from "./settings-tool-cards-authoring.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * Making a Bot and writing a skill by asking any Bot (`create_bot`, `write_skill`), drawn in the
 * conversation by their own cards: waiting on the person with the Bot or the skill as it would be and
 * the whole of its instructions, running, then as what came of it, from the result the server wrote.
 * The transcript draws the same thing live and from history after a reload, so this is both.
 *
 * FOUND IN DOGFOODING (9 Dec 2026): a Bot made from a template couldn't make a Bot, because making one
 * was a browser tool only the General Assistant held. Both are now OpenBot settings tools every Bot
 * holds, and each needs a card of its own, never the plain tool line.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const approvals = approvalInboxResponse(url.pathname, {
        requests: waitingRequests(),
      });
      if (approvals) return approvals;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function messagesOf(calls: readonly Call[]): Message[] {
  return calls.flatMap((call): Message[] => [
    { id: `${call.id}-ask`, role: "user", content: call.ask },
    {
      id: `${call.id}-call`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: call.id,
          type: "function",
          function: {
            name: `mcp__openbot-settings__${call.tool}`,
            arguments: JSON.stringify(call.args),
          },
        },
      ],
    },
    ...(call.result === undefined
      ? []
      : [
          {
            id: `${call.id}-result`,
            role: "tool" as const,
            toolCallId: call.id,
            content: call.result,
          },
        ]),
  ]);
}

function draw(scene: Scene) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(CALLS.filter((call) => call.scene === scene))}
        restoring={false}
      />
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

const cardsOf = (container: HTMLElement, selector: string) => [
  ...container.querySelectorAll<HTMLElement>(selector),
];

test("making a Bot asks with the Bot and its whole instructions, then draws the new Bot with a link to its page", async () => {
  const view = draw("bot");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(waiting.getByText("Make a new Bot, CEO talks")).toBeTruthy();
  const asked = waiting.getByText("CEO talks", { selector: "span" });
  expect(asked.closest("[data-bot]")?.getAttribute("data-bot")).toBe(
    "CEO talks",
  );
  // The whole of the instructions, never the server's 240-character row.
  const instructions = view.container.querySelector(
    "[data-create-bot=approval] [data-instructions]",
  );
  expect(instructions?.textContent).toContain(
    "Ask for the audience and the date when you aren't told them.",
  );
  expect(
    view.container
      .querySelector("[data-create-bot=approval] [data-visibility]")
      ?.getAttribute("data-visibility"),
  ).toBe("private");

  await view.findAllByRole("link", { name: "Open CEO talks" });
  const cards = cardsOf(view.container, "[data-slot=bot-card]");
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "running",
    "done",
    "done",
    "refused",
  ]);
  const [running, made, shared, refused] = cards.map((card) => within(card));
  expect(cards[0]?.getAttribute("aria-busy")).toBe("true");
  expect(running?.getByText("Board prep")).toBeTruthy();

  // The new Bot as the app draws one: its avatar, its name, and its page one press away.
  expect(cards[1]?.querySelector("figcaption svg")).toBeTruthy();
  expect(
    made?.getByRole("link", { name: "Open CEO talks" }).getAttribute("href"),
  ).toBe("/bots/bot_ceo_talks");
  expect(
    cards[1]
      ?.querySelector("[data-visibility]")
      ?.getAttribute("data-visibility"),
  ).toBe("private");
  expect(
    shared?.getByRole("link", { name: "Open CEO talks" }).getAttribute("href"),
  ).toBe("/bots/bot_ceo_talks_all");
  expect(
    cards[2]
      ?.querySelector("[data-visibility]")
      ?.getAttribute("data-visibility"),
  ).toBe("public");

  // A refusal says why, in the server's words, and links nowhere.
  expect(
    refused?.getByText(
      'An admin has turned off "Use Bots" for you, so that wasn\'t done.',
    ),
  ).toBeTruthy();
  expect(refused?.queryByRole("link")).toBeNull();
});

test("writing a skill asks with the skill as Skills lists it, then draws it new or changed with a link to it", async () => {
  const view = draw("skill");
  const regions = await view.findAllByRole("region", {
    name: "Waiting for your approval",
  });
  expect(regions.length).toBe(2);
  const [fresh, edit] = regions.map((region) => within(region));
  expect(fresh?.getByText("Write a new skill, /weekly-report")).toBeTruthy();
  expect(
    regions[0]
      ?.querySelector("[data-write-skill=create] [data-instructions]")
      ?.textContent?.startsWith("Read this week's closed Linear issues"),
  ).toBe(true);
  expect(edit?.getByText("Change your skill /standup")).toBeTruthy();
  // A change shows only what changed, each row by its name on the Skills page.
  expect(
    [
      ...(regions[1]?.querySelectorAll(
        "[data-write-skill=edit] [data-slot=item-title]",
      ) ?? []),
    ].map((title) => title.textContent),
  ).toEqual(["Standup", "One-liner", "Instructions"]);

  await view.findByRole("link", { name: "Open Weekly report" });
  const cards = cardsOf(view.container, "[data-settings-card]").filter(
    (card) => !card.closest("section"),
  );
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "running",
    "done",
    "done",
    "refused",
  ]);
  const [running, made, changed, refused] = cards.map((card) => within(card));
  expect(running?.getByText("Write /triage")).toBeTruthy();
  expect(
    made
      ?.getByRole("link", { name: "Open Weekly report" })
      .getAttribute("href"),
  ).toBe("/skills/weekly-report");
  expect(cards[1]?.querySelector("[data-write-skill=create]")).toBeTruthy();
  expect(changed?.getByText("Change /standup")).toBeTruthy();
  expect(cards[2]?.querySelector("[data-write-skill=edit]")).toBeTruthy();
  expect(
    changed?.getByRole("link", { name: "Open Standup" }).getAttribute("href"),
  ).toBe("/skills/standup");
  expect(
    refused?.getByText(
      "/onboarding is a skill written for everyone. Choose another command for a skill of your own.",
    ),
  ).toBeTruthy();
  expect(refused?.queryByRole("link")).toBeNull();
});

test("an approval to make a Bot or write a skill says which, in a person's words", () => {
  const asks = (tool: string, args?: unknown, target?: unknown) =>
    approvalPhrase({
      toolRef: `openbot-settings/${tool}`,
      scope: "openbot-settings",
      ...(args === undefined ? {} : { args }),
      ...(target === undefined ? {} : { target }),
    });
  const ceo = CALLS.find((call) => call.id === "call-create-waiting");
  const weekly = CALLS.find((call) => call.id === "call-skill-waiting");
  const standup = CALLS.find((call) => call.id === "call-skill-edit-waiting");
  expect(asks("create_bot", ceo?.args, { change: ceo?.change })).toBe(
    "make a new Bot, CEO talks",
  );
  expect(asks("create_bot", { name: "Expenses" })).toBe(
    "make a new Bot, Expenses",
  );
  expect(asks("create_bot")).toBe("make a new Bot");
  expect(asks("write_skill", weekly?.args, { change: weekly?.change })).toBe(
    "write a new skill, /weekly-report",
  );
  expect(asks("write_skill", standup?.args, { change: standup?.change })).toBe(
    "change your skill /standup",
  );
  expect(asks("write_skill", { slug: "weekly-report" })).toBe("write a skill");
  // A saved rule is titled as its card was, never by the tool's name.
  expect(
    ruleTitle({ toolRef: "openbot-settings/create_bot", scope: "*" }).title,
  ).toBe("Make a new Bot");
  expect(
    ruleTitle({ toolRef: "openbot-settings/write_skill", scope: "*" }).title,
  ).toBe("Write a skill");
});
