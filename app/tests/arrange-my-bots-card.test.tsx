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
import { ranResult } from "./settings-tool-cards-admin.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * `arrange_my_bots`'s card in the conversation: the person's own order of their Bots read as the Bot
 * rail draws it (pinned first, each group a heading with its Bots under it, a folded group closed),
 * a change waiting with its before and after, then the order as it is now with what moved marked,
 * and a refusal in the server's words. The transcript draws the same thing live and from history
 * after a reload, so this is both.
 */

const ledger = { botId: "bot-ledger", name: "Ledger", pinned: true };
const scout = { botId: "bot-scout", name: "Scout", pinned: false };
const atlas = { botId: "bot-atlas", name: "Atlas", pinned: false };
const quill = { botId: "bot-quill", name: "Quill", pinned: false };

const ORDER = {
  entries: [
    { kind: "bot", bot: ledger },
    {
      kind: "group",
      group: {
        id: "grp-sales",
        name: "Sales",
        folded: false,
        bots: [scout, atlas],
      },
    },
    {
      kind: "group",
      group: { id: "grp-old", name: "Old", folded: true, bots: [quill] },
    },
  ],
};

const MOVED = {
  entries: [
    { kind: "bot", bot: ledger },
    { kind: "bot", bot: atlas },
    {
      kind: "group",
      group: { id: "grp-sales", name: "Sales", folded: false, bots: [scout] },
    },
    {
      kind: "group",
      group: { id: "grp-old", name: "Old", folded: true, bots: [quill] },
    },
  ],
};

const MOVE_CHANGE = {
  before: { bot: "bot-atlas", group: "grp-sales" },
  after: { bot: "bot-atlas", group: null },
  summary: "Move Atlas out of Sales, under Ledger",
  changes: [{ label: "Atlas", before: "In Sales", after: "Under Ledger" }],
};

const GROUP_TAKEN =
  "You already have a group called Sales. Choose another name.";

type Call = {
  id: string;
  ask: string;
  args: Record<string, unknown>;
  result?: string;
  change?: unknown;
};

const CALLS: Call[] = [
  {
    id: "call-arrange-show",
    ask: "How are my Bots arranged?",
    args: { action: "show" },
    result: ranResult({ action: "show", order: ORDER }),
  },
  {
    id: "call-arrange-move-waiting",
    ask: "Take Atlas out of Sales and put it under Ledger.",
    args: { action: "move", bot: "Atlas", after: "Ledger" },
    change: MOVE_CHANGE,
  },
  {
    id: "call-arrange-move-done",
    ask: "Yes.",
    args: { action: "move", bot: "Atlas", after: "Ledger" },
    result: ranResult({
      action: "move",
      bot: { id: "bot-atlas", name: "Atlas" },
      order: MOVED,
      ...MOVE_CHANGE,
      summary: "Moved Atlas out of Sales, under Ledger",
    }),
  },
  {
    id: "call-arrange-group-refused",
    ask: "Make another group called Sales with Quill.",
    args: { action: "create_group", name: "Sales", bots: ["Quill"] },
    result: `Refused. ${GROUP_TAKEN}`,
  },
];

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  const waiting = CALLS.filter((call) => call.result === undefined).map(
    (call) => ({
      id: `approval-${call.id}`,
      status: "pending",
      createdAt: "2026-12-31T10:00:00.000Z",
      action: {
        botId: "bot-ledger",
        toolRef: "openbot-settings/arrange_my_bots",
        effect: "write",
        scope: "openbot-settings",
        threadId: "thread-arrange",
        toolCallId: call.id,
        args: call.args,
        target: { change: call.change },
        policy: {
          behaviour: "ask",
          source: "safety",
          reason: "You asked to review changes before they happen.",
          closed: false,
        },
      },
    }),
  );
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
        requests: waiting,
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

function messages(): Message[] {
  return CALLS.flatMap((call): Message[] => [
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
            name: "mcp__openbot-settings__arrange_my_bots",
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

function draw() {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript busy={false} messages={messages()} restoring={false} />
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

test("the order reads as the Bot rail draws it; a move waits with its before and after, then shows the order now with the Bot that moved marked; a group name already taken is refused", async () => {
  const view = draw();
  const [waiting] = await view.findAllByRole("region", {
    name: "Waiting for your approval",
  });
  if (!waiting) throw new Error("no approval");
  expect(within(waiting).getByTestId("before-after")).toBeTruthy();

  await view.findByText("Your Bots now");
  const [shown, moved, refused] = cardsOf(view.container);
  if (!shown || !moved || !refused) throw new Error("no cards");

  // Shown top to bottom: the pinned Bot, then the open group's Bots; a folded group hides its own.
  const bots = (card: HTMLElement) =>
    [...card.querySelectorAll<HTMLElement>("[data-bot]")].map(
      (row) => row.dataset.bot,
    );
  expect(bots(shown)).toEqual(["bot-ledger", "bot-scout", "bot-atlas"]);
  expect(
    shown.querySelector('[data-bot="bot-ledger"]')?.hasAttribute("data-pinned"),
  ).toBe(true);
  const sales = within(shown).getByRole("list", { name: "Sales" });
  expect(within(sales).getAllByRole("listitem")).toHaveLength(2);
  const old = shown.querySelector('[data-group="grp-old"]');
  expect(old?.hasAttribute("data-folded")).toBe(true);
  expect(within(shown).queryByRole("list", { name: "Old" })).toBeNull();
  expect(within(shown).getByText("4 Bots · 2 groups")).toBeTruthy();

  // The order as it is now, the Bot that moved marked.
  expect(within(moved).getByText("Changed")).toBeTruthy();
  expect(bots(moved)).toEqual(["bot-ledger", "bot-atlas", "bot-scout"]);
  expect(
    [...moved.querySelectorAll<HTMLElement>("[data-changed]")].map(
      (row) => row.dataset.bot,
    ),
  ).toEqual(["bot-atlas"]);

  expect(within(refused).getByText(GROUP_TAKEN)).toBeTruthy();
  expect(within(refused).getByText("Not changed")).toBeTruthy();
  expect(within(refused).getByText('Group your Bots as "Sales"')).toBeTruthy();
});
