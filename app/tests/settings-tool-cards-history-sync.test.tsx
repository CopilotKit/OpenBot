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
import { tileOf } from "@/components/settings-tools/manage-enterprise-history-card";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  HISTORY_CALLS,
  type HistoryCall,
  type HistoryScene,
  historyWaitingRequests,
  PAUSED_REFUSAL,
} from "./settings-tool-cards-history-sync.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * `manage_enterprise_history`'s card in the conversation: Admin, Enterprise history's list read as
 * that screen lists it, a pause and a disconnect waiting on the admin with their own before and
 * after and who they reach, then what came of each, from the result the server wrote. The transcript
 * draws the same thing live and from history after a reload, so this is both. The same calls are
 * drawn in a real browser, beside the screens they change, by
 * settings-tool-cards-history-sync-layout.test.tsx.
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
        requests: historyWaitingRequests(),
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

function messagesOf(calls: readonly HistoryCall[]): Message[] {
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

function draw(scene: HistoryScene) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(
          HISTORY_CALLS.filter((call) => call.scene === scene),
        )}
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
  ...container.querySelectorAll<HTMLElement>(
    "[data-slot=admin-change-card], [data-settings-card]",
  ),
];

const waitingCard = async (view: ReturnType<typeof draw>) =>
  within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );

test("a source's tile is the same component on every render, so the card keeps its mark instead of remounting it", () => {
  expect(tileOf("claude-enterprise")).toBe(tileOf("claude-enterprise"));
  expect(tileOf("chatgpt-enterprise")).toBe(tileOf("chatgpt-enterprise"));
  expect(tileOf("claude-enterprise")).not.toBe(tileOf("chatgpt-enterprise"));
});

test("the list reads as Enterprise history lists it, and a sync now says what the last one brought", async () => {
  const view = draw("history-read");
  await view.findByText("2 of 2 connected");
  const [list, synced] = cardsOf(view.container);
  if (!list || !synced) throw new Error("no cards");
  const rows = within(list);
  expect(rows.getByText("Claude Enterprise")).toBeTruthy();
  expect(rows.getByText("ChatGPT Enterprise")).toBeTruthy();
  // Each source's state in the screen's own words (`syncSummary`).
  expect(rows.getByText(/^Synced \d+ minutes ago$/)).toBeTruthy();
  expect(rows.getByText(/^Last sync failed /)).toBeTruthy();
  expect(rows.getByText("Open Enterprise history")).toBeTruthy();
  // Never the key, only its last four characters, and those not on a list row at all.
  expect(list.textContent).not.toContain("Pq7R");

  const card = within(synced);
  expect(card.getByText("Sync Claude Enterprise now")).toBeTruthy();
  expect(card.getByText("Changed")).toBeTruthy();
  expect(card.getByText("Northwind Freight · Enterprise history")).toBeTruthy();
  expect(card.getByText("Next sync")).toBeTruthy();
  expect(card.getByText("Where it stands")).toBeTruthy();
  expect(card.getByText("Sync every hour")).toBeTruthy();
  expect(
    card.getByText(
      "Syncing now. The next sync starts an hour after this one ends.",
    ),
  ).toBeTruthy();
  expect(
    card.getByText("112 new conversations and 27 updated ones, for 38 people."),
  ).toBeTruthy();
  expect(card.getByText("Open Claude Enterprise")).toBeTruthy();
});

test("a pause waits with its before and after, then the switch reads off; a sync now while paused says why not", async () => {
  const view = draw("history-pause");
  const waiting = await waitingCard(view);
  expect(
    waiting.getByText("Pause Claude Enterprise's hourly sync"),
  ).toBeTruthy();
  expect(waiting.getByText("What it would change")).toBeTruthy();
  expect(waiting.getByText("Sync every hour")).toBeTruthy();
  expect(
    waiting.getByText(/nothing new comes in until it's turned back on/),
  ).toBeTruthy();

  await view.findByText("Where it stands");
  const [paused, refused] = cardsOf(view.container);
  if (!paused || !refused) throw new Error("no cards");
  const card = within(paused);
  expect(card.getByText("Changed")).toBeTruthy();
  expect(
    card.getByText("Paused. Nothing is brought in until you turn it back on."),
  ).toBeTruthy();
  const hourly = card.getByRole("switch", { name: "Sync every hour" });
  expect(hourly.getAttribute("aria-checked")).toBe("false");

  expect(within(refused).getByText(PAUSED_REFUSAL)).toBeTruthy();
  expect(within(refused).getByText("Not changed")).toBeTruthy();
  expect(within(refused).getByText("Sync Claude Enterprise now")).toBeTruthy();
});

test("a disconnect says the key is deleted, once, and what stays with people", async () => {
  const view = draw("history-disconnect");
  const waiting = await waitingCard(view);
  expect(waiting.getByText("Disconnect ChatGPT Enterprise")).toBeTruthy();
  expect(waiting.getByText("Key …Zt4k")).toBeTruthy();
  expect(waiting.getByText("Deleted")).toBeTruthy();
  expect(waiting.getByText("The key is deleted for good.")).toBeTruthy();
  expect(
    waiting.getByText(/Those already brought in stay with their people/),
  ).toBeTruthy();

  await view.findByText("Open Enterprise history");
  const [done] = cardsOf(view.container);
  if (!done) throw new Error("no card");
  const card = within(done);
  expect(card.getByText("Disconnect ChatGPT Enterprise")).toBeTruthy();
  expect(card.getByText("Changed")).toBeTruthy();
  expect((done.textContent ?? "").match(/deleted for good/g)?.length ?? 0).toBe(
    1,
  );
  // Gone, so there's no hourly switch to show for it.
  expect(card.queryByText("Where it stands")).toBeNull();
});
