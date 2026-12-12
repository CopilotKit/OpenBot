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
import {
  ACTIVITY_CALLS,
  type ActivityCall,
  RUNNING_LOOKS,
  readResult,
} from "./settings-tool-cards-proactivity-activity.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * What the person's Bots looked at, how many looks a day they used, and an item their Chief of
 * Staff held back brought to them anyway, asked of any Bot (`get_proactivity_activity`,
 * `raise_held_back_item`): each drawn in the conversation by its own card, from the answer as the
 * server writes it, live and from history after a reload alike.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "not served" }, { status: 404 }),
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

function messagesOf(calls: readonly ActivityCall[]): Message[] {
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

function draw(calls: readonly ActivityCall[]) {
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

test("the looks, newest first: how each ended, what woke it and what it cost, and what a Chief of Staff held back", async () => {
  const view = draw(ACTIVITY_CALLS);
  await view.findByText("What your Bots looked at");
  const [looks, usage, raised] = cardsOf(view.container);
  if (!looks || !usage || !raised) throw new Error("missing a card");

  const ended = [...looks.querySelectorAll("[data-look]")].map((row) => [
    row.getAttribute("data-look"),
    row.querySelector("[data-ended]")?.getAttribute("data-ended"),
  ]);
  expect(ended).toEqual([
    ["look-held", "held_back"],
    ["look-round", "raised"],
    ["look-follower", "quiet"],
    ["look-capped", "skipped"],
  ]);
  const row = (id: string) =>
    looks.querySelector<HTMLElement>(`[data-look="${id}"]`)?.textContent ?? "";
  // Woken by what Inbox raised, and the item it held back from Inbox, not raised yet.
  expect(row("look-held")).toContain(
    "Looked because Inbox reported something.",
  );
  const held = looks.querySelector('[data-held-item="held-lunch"]');
  expect(held?.textContent).toContain("Lunch with Dana moved to 1pm");
  expect(held?.textContent).not.toContain("Raised anyway");
  // A Bot's look in the round costs nothing more; the round's lead costs one.
  expect(row("look-follower")).toContain(
    "Cost no look. It was part of its Chief of Staff's round.",
  );
  expect(row("look-round")).toContain("Counted as 1 look.");
  expect(row("look-round")).toContain(
    "Read 5 items from Gmail and 2 from Google Calendar.",
  );
  // A skipped look says why, and costs nothing.
  expect(row("look-capped")).toContain("It used its looks for the day.");
  expect(row("look-capped")).toContain("Cost no look.");
  within(looks).getByText("There are older looks. Ask your Bot for them.");
  expect(looks.querySelector("[data-screen-link]")?.getAttribute("href")).toBe(
    "/settings/chief-of-staff",
  );
});

test("a look paused at its limit reads as waiting on the person, never as looking; one under way, or from an older server, as looking", async () => {
  const view = draw([
    {
      id: "call-running",
      tool: "get_proactivity_activity",
      ask: "What are my Bots doing?",
      args: {},
      result: readResult({ looks: RUNNING_LOOKS, more: false }),
    },
  ]);
  await view.findByText("What your Bots looked at");
  const [looks] = cardsOf(view.container);
  if (!looks) throw new Error("missing the card");
  expect(
    [...looks.querySelectorAll("[data-look]")].map((row) => {
      const badge = row.querySelector("[data-ended]");
      return [
        row.getAttribute("data-look"),
        badge?.getAttribute("data-ended"),
        badge?.getAttribute("data-waiting"),
        badge?.getAttribute("data-variant"),
      ];
    }),
  ).toEqual([
    ["look-paused", "running", "true", "warning"],
    ["look-under-way", "running", "false", "in-progress"],
    ["look-older-server", "running", "false", "in-progress"],
  ]);
});

test("the day's looks: today and this week, each Bot's share of its allowance, and what woke them", async () => {
  const view = draw(ACTIVITY_CALLS);
  await view.findByText("Your looks today");
  const [, usage] = cardsOf(view.container);
  if (!usage) throw new Error("missing the usage card");
  const tile = (label: string) =>
    usage.querySelector(`[data-tile="${label}"]`)?.textContent ?? "";
  expect(tile("Today")).toContain("3");
  expect(tile("Today")).toContain("2 changes checked, not woken");
  expect(tile("This week")).toContain("19");
  // The Chief of Staff's allowance as a bar; a Bot only in its rounds has none of its own.
  const bars = [...usage.querySelectorAll("[data-look]")].map((one) => [
    one.getAttribute("data-look"),
    one.querySelector("[data-slot=progress]")?.getAttribute("aria-valuenow") ??
      null,
  ]);
  expect(bars).toEqual([
    ["cos", "2"],
    ["inbox", null],
    ["calendar", null],
  ]);
  expect(usage.querySelector('[data-look="calendar"]')?.textContent).toContain(
    "1 was in your Chief of Staff's round.",
  );
  expect(
    [...usage.querySelectorAll("[data-wake]")].map((one) =>
      one.getAttribute("data-wake"),
    ),
  ).toEqual(["schedule", "bot_report", "run_now"]);
});

test("Raise anyway: the item and the Bot it came from, raised, and where it went", async () => {
  const view = draw(ACTIVITY_CALLS);
  await view.findByText("Raise what your Chief of Staff held back");
  const [, , raised] = cardsOf(view.container);
  if (!raised) throw new Error("missing the raise card");
  const card = within(raised);
  card.getByText("Raised");
  card.getByText("Lunch with Dana moved to 1pm");
  card.getByText("From Inbox, held back by your Chief of Staff");
  expect(raised.querySelector("[data-screen-link]")?.getAttribute("href")).toBe(
    "/bots",
  );
});
