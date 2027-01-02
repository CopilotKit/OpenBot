import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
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
  ORGANIZATION_ANSWER,
} from "./settings-tool-cards-bot-usage.calls";
import { readResult } from "./settings-tool-cards-skills.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * How a Bot is used, drawn in the conversation by `get_bot_usage`'s own card as Bot Admin draws
 * it: one Bot's Activity (its stat cards with failed and skipped runs, the conversations per day and
 * the people who used it most), every Bot together as Bot Admin home shows them, and a refusal in
 * the server's words. The transcript draws the same thing live and from history after a reload.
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
      const approvals = approvalInboxResponse(url.pathname, { requests: [] });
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
    {
      id: `${call.id}-result`,
      role: "tool" as const,
      toolCallId: call.id,
      content: call.result,
    },
  ]);
}

function draw(calls: readonly Call[]) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(calls)}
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

const cardsOf = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>("[data-settings-card]"),
];

/** Each tile in a card, by its name: its number and the lines under it. */
function tilesOf(card: HTMLElement) {
  return Object.fromEntries(
    within(card)
      .getAllByRole("group")
      .map((group) => [
        group.getAttribute("aria-label"),
        [
          group.querySelector("[data-tile-value]")?.textContent,
          ...[...group.querySelectorAll("[data-tile-note],[data-trend]")].map(
            (line) => line.textContent,
          ),
        ],
      ]),
  );
}

test("one Bot's Activity, every Bot together and a refusal read as Bot Admin draws them", async () => {
  const view = draw(CALLS);
  await view.findByRole("list", { name: "Most active" });
  const [bot, organization, refused] = cardsOf(view.container);
  expect(
    [bot, organization, refused].map((card) => card?.dataset.state),
  ).toEqual(["done", "done", "refused"]);

  // One Bot: the Activity tab's five stat cards, failed and skipped runs beside the rest.
  const one = bot as HTMLElement;
  expect(
    one.querySelector("[data-bot-usage]")?.getAttribute("data-bot-usage"),
  ).toBe("bot");
  expect(tilesOf(one)).toEqual({
    Conversations: ["42", "+20% vs the 7 days before"],
    "People using it": ["9", "of 62 with access", "+29% vs the 7 days before"],
    Runs: ["118", "3 failed", "+23% vs the 7 days before"],
    "Routine and trigger runs": [
      "23",
      "4 skipped by their condition",
      "+10% vs the 7 days before",
    ],
    "Estimated spend": [
      "$22.31",
      "Mostly Claude Sonnet 5.5",
      "+24% vs the 7 days before",
    ],
  });
  expect(
    // The chart, not the Bot's orb in the card's header.
    within(one)
      .getByRole("img", { name: /conversations over/ })
      .getAttribute("aria-label")
      ?.replace(/\s/g, " "),
  ).toBe("42 conversations over the last 7 days, busiest on Dec 15");
  expect(
    within(within(one).getByRole("list", { name: "Most active" }))
      .getAllByRole("listitem")
      .map((person) =>
        person.querySelector("[data-person]")?.getAttribute("data-person"),
      ),
  ).toEqual(["user_8f2c", "user_19ab"]);
  expect(
    within(one)
      .getByRole("link", { name: /Open activity/i })
      .getAttribute("href"),
  ).toBe("/bot-admin/deal-desk/activity?days=7");

  // Every Bot: Bot Admin home's four stat cards, then each Bot that ran with its estimated spend.
  const all = organization as HTMLElement;
  expect(tilesOf(all)).toEqual({
    Bots: ["12", "8 active"],
    Conversations: ["640", "+14% vs the 30 days before"],
    "Estimated spend": [
      "$339.20",
      "Mostly Claude Sonnet 5.5",
      "+12% vs the 30 days before",
    ],
    "People using bots": [
      "41",
      "of 62 in the workspace",
      "+8% vs the 30 days before",
    ],
  });
  expect(
    [...all.querySelectorAll("[data-bot]")].map((row) => [
      row.getAttribute("data-bot"),
      row.textContent,
    ]),
  ).toEqual([
    ["deal-desk", expect.stringContaining("$96.46")],
    ["research-assistant", expect.stringContaining("$61.10")],
    ["payroll", expect.stringContaining("Not priced")],
  ]);
  expect(all.querySelector("[data-more]")).toBeTruthy();

  // Refused in the server's own words.
  expect(within(refused as HTMLElement).getByRole("status").textContent).toBe(
    "Only the Bot's owner, its Bot admins and your organization's admins can see how it's used.",
  );
});

/*
 * A Bot that ran only on models with no known price (an organization's own or self-hosted ones) is
 * "Not priced" in the list, never $0.00, which reads as free; a Bot whose spend really rounds to
 * nothing still reads $0.00; and an answer from a server older than the per-Bot count reads as before.
 */
test("each Bot that ran only on models with no known price reads Not priced, never $0.00", async () => {
  const [first, second] = ORGANIZATION_ANSWER.organization.byBot;
  const answer = {
    ...ORGANIZATION_ANSWER,
    organization: {
      ...ORGANIZATION_ANSWER.organization,
      byBot: [
        { ...first, estimatedUsd: 0, unpricedRequests: 12 },
        { ...second, estimatedUsd: 0, unpricedRequests: 0 },
        {
          ...second,
          botId: "older-server",
          estimatedUsd: 0,
          unpricedRequests: undefined,
        },
      ],
    },
  };
  const view = draw([
    {
      ...CALLS[1],
      result: readResult(answer),
    } as Call,
  ]);
  await view.findAllByRole("group");
  const [card] = cardsOf(view.container);
  expect(
    [...(card?.querySelectorAll("[data-bot]") ?? [])].map((row) => [
      row.getAttribute("data-bot"),
      row.querySelector("[data-spend]")?.textContent,
    ]),
  ).toEqual([
    ["deal-desk", "Not priced"],
    ["research-assistant", "$0.00"],
    ["older-server", "$0.00"],
  ]);
});

test("a card drawn again from history is the same card", async () => {
  const markup = (container: HTMLElement) =>
    cardsOf(container).map((card) =>
      card.outerHTML.replace(/_r_[0-9a-z]+_/g, "_r_"),
    );
  const first = draw(CALLS);
  await first.findByRole("list", { name: "Most active" });
  await settleReactWork();
  const before = markup(first.container);
  cleanup();
  queryClient.clear();
  const again = draw(CALLS);
  await again.findByRole("list", { name: "Most active" });
  await settleReactWork();
  expect(markup(again.container)).toEqual(before);
  expect(before.length).toBe(CALLS.length);
});
