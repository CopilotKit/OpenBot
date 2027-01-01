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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import {
  planPriceResultOf,
  runUsageResultOf,
} from "@/components/settings-tools/org-usage-tool-results";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { BOTS } from "./card-bot-finish.calls";
import {
  CALLS,
  type Call,
  PRICE_ADMINS_ONLY,
  RUNS_YOUR_OWN,
} from "./settings-tool-cards-org-usage.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * The Usage page's runs and the Estimate your bill page's price, drawn in the conversation by
 * get_run_usage's and get_plan_price's own cards: everybody's runs for an admin, a member who asked
 * for everybody's shown their own and told so, the three numbers, a member shown no price and why,
 * and a refusal in the server's words. Each Bot is drawn in its own finish, or neutral where nobody
 * here knows it. The transcript draws the same thing live and from history after a reload.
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
  queryClient.setQueryData(agentListQueryOptions().queryKey, BOTS as never);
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

/** Each Bot's row: the Bot, its orb (unknown: neutral), and its runs. */
const rowsOf = (card: HTMLElement) =>
  [...card.querySelectorAll<HTMLElement>(".org-use-row")].map((row) => [
    row.getAttribute("data-usage-group"),
    row.querySelector("[data-bot-orb]")?.getAttribute("data-bot-orb"),
    row.querySelector("b")?.textContent,
  ]);

/** The price breakdown's rows, as the page's `dl` reads. */
const priceOf = (card: HTMLElement) =>
  [...card.querySelectorAll("[data-slot=price-breakdown] > div")].map((row) => [
    row.querySelector("dt")?.textContent,
    row.querySelector("dd")?.textContent,
  ]);

test("runs and the price read as their pages draw them, and a member is told what they're shown", async () => {
  const view = draw(CALLS);
  await waitFor(() =>
    expect(cardsOf(view.container)).toHaveLength(CALLS.length),
  );
  const [everyone, own, priced, noPrice, refused] = cardsOf(
    view.container,
  ) as HTMLElement[];
  expect(cardsOf(view.container).map((card) => card.dataset.state)).toEqual([
    "done",
    "done",
    "done",
    "done",
    "refused",
  ]);

  // Everybody's runs: the total, a bar a day, and each Bot's runs, a stranger drawn neutral.
  const all = everyone as HTMLElement;
  expect(
    all.querySelector("[data-run-usage]")?.getAttribute("data-run-usage"),
  ).toBe("organization");
  expect(all.querySelector("[data-slot=usage-top] strong")?.textContent).toBe(
    "12 runs",
  );
  expect(
    within(all).getByRole("group", { name: /Daily runs/ }).children,
  ).toHaveLength(7);
  await waitFor(() =>
    expect(rowsOf(all)).toEqual([
      ["bot-ruby", "bot-ruby", "9"],
      ["bot-stranger", "unknown", "3"],
    ]),
  );
  expect(all.querySelector("[data-note]")).toBeNull();
  expect(
    within(all)
      .getByRole("link", { name: /Open usage/i })
      .getAttribute("href"),
  ).toBe("/settings/usage");

  // A member who asked for everybody's: their own, and a plain word saying so.
  const mine = own as HTMLElement;
  expect(
    mine.querySelector("[data-run-usage]")?.getAttribute("data-run-usage"),
  ).toBe("mine");
  expect(mine.querySelector("[data-note]")?.textContent).toBe(RUNS_YOUR_OWN);
  await waitFor(() =>
    expect(rowsOf(mine)).toEqual([["bot-auto", "bot-auto", "2"]]),
  );

  // The price: the page's three rows, as they are, and its page a press away.
  expect(priceOf(priced as HTMLElement)).toEqual([
    ["3 seats", "$15"],
    ["One more seat", "+$5"],
    ["Estimated monthly total", "$15"],
  ]);
  expect(
    within(priced as HTMLElement)
      .getByRole("link", { name: /Open price breakdown/i })
      .getAttribute("href"),
  ).toBe("/settings/billing/estimate");

  // A member: no price, as the page shows them none, and why; no page to open.
  const none = noPrice as HTMLElement;
  expect(
    none.querySelector("[data-plan-price]")?.getAttribute("data-plan-price"),
  ).toBe("admins_only");
  expect(priceOf(none)).toEqual([]);
  expect(within(none).getByRole("status").textContent).toBe(PRICE_ADMINS_ONLY);
  expect(within(none).queryByRole("link", { name: /Open/ })).toBeNull();

  // Refused in the server's own words.
  expect(within(refused as HTMLElement).getByRole("status").textContent).toBe(
    "What the plan costs is shown only to the person who asks, and other people read this conversation. Ask for it in a conversation of your own.",
  );
});

test("a card drawn again from history is the same card", async () => {
  const markup = (container: HTMLElement) =>
    cardsOf(container).map((card) =>
      card.outerHTML.replace(/_r_[0-9a-z]+_/g, "_r_"),
    );
  const first = draw(CALLS);
  await waitFor(() =>
    expect(first.container.querySelectorAll("[data-bot-orb]").length).toBe(3),
  );
  await settleReactWork();
  const before = markup(first.container);
  cleanup();
  queryClient.clear();
  const again = draw(CALLS);
  await waitFor(() =>
    expect(again.container.querySelectorAll("[data-bot-orb]").length).toBe(3),
  );
  await settleReactWork();
  expect(markup(again.container)).toEqual(before);
  expect(before.length).toBe(CALLS.length);
});

test("the answers are read leniently, and never as another tool's", () => {
  expect(runUsageResultOf({ kind: "usage" })).toBeUndefined();
  expect(runUsageResultOf("not json")).toBeUndefined();
  expect(
    runUsageResultOf({
      kind: "run_usage",
      action: "organization",
      days: "seven",
      total: -1,
      perDay: [{ date: "2026-12-30", runs: "many" }, { runs: 2 }],
      byBot: [{ botId: "b1", name: null, runs: 2 }, { name: "no id" }],
    }),
  ).toEqual({
    kind: "run_usage",
    action: "organization",
    askedFor: null,
    days: 7,
    total: 0,
    perDay: [{ date: "2026-12-30", runs: 0 }],
    byBot: [{ botId: "b1", name: null, runs: 2 }],
    notes: [],
    screens: [],
  });
  expect(planPriceResultOf({ kind: "run_usage" })).toBeUndefined();
  // A price the server didn't give is no price, whatever it says of why.
  expect(
    planPriceResultOf({ kind: "plan_price", why: "priced", price: null }),
  ).toMatchObject({ price: null, why: "not_managed_here" });
});
