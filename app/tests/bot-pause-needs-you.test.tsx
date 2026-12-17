import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { WaitingForYou } from "@/components/approvals/waiting";
import { BotNeedsYou } from "@/components/needs-you/board";
import { channelKeys } from "@/lib/channels/queries";
import {
  APPROVALS_PATH,
  approvalInboxResponse,
  approvalWriteResponse,
} from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { CONVERSATIONS_PATH, TASKS_PATH } from "./conversations-api";
import { CHECK_IN_ITEMS_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's own pause, held by the server as an approval, is listed under Needs you like any approval:
 * a yes or no is answered on its row with the same buttons, and one that asks for something to fill
 * in opens its conversation, where its card holds the form.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const THREAD = "pause-thread";

function pause(
  id: string,
  interrupt: Record<string, unknown>,
  action: Record<string, unknown> = {},
) {
  return {
    id,
    status: "pending",
    createdAt: "2026-12-17T09:00:00Z",
    action: {
      botId: "finance-agent",
      toolRef: `interrupt/${String(interrupt.reason)}`,
      effect: "write",
      scope: "finance-agent",
      threadId: THREAD,
      policy: {
        behaviour: "ask",
        source: "default",
        reason: "The Bot paused to ask you.",
      },
      ...action,
    },
    interrupt,
  };
}

const confirmation = pause("pause-confirm", {
  id: "int_confirm",
  reason: "confirmation",
  message: "Archive last quarter's drafts?",
});
const question = pause("pause-form", {
  id: "int_report_scope",
  reason: "input_required",
  title: "Which report?",
  message: "Which quarter should I report on?",
  responseSchema: {
    type: "object",
    required: ["quarter"],
    properties: { quarter: { type: "string", enum: ["Q1", "Q2", "Q3", "Q4"] } },
  },
});
const tooLate = pause("pause-late", {
  id: "int_late",
  reason: "confirmation",
  message: "Send the reminder now?",
  expiresAt: "2020-01-01T00:00:00Z",
});

let requests: unknown[] = [];
const sent: { path: string; body: unknown }[] = [];

function serving() {
  sent.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const bots = answerBotsList(input, init, {
      visible: [{ id: "finance-agent", name: "Ledger" }],
    });
    if (bots) return bots;
    if (init?.method && init.method !== "GET") {
      sent.push({
        path: pathOf(url),
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      return (
        approvalWriteResponse(input, init, { requests }) ??
        Response.json({ ok: true })
      );
    }
    const approvals = approvalInboxResponse(url, {
      enabled: true,
      requests,
      questions: [],
    });
    if (approvals) return approvals;
    if (pathOf(url) === CHECK_IN_ITEMS_PATH)
      return Response.json({ checkInItems: [], nextCursor: null });
    if (url.split("?")[0] === TASKS_PATH)
      return Response.json({ tasks: [], nextCursor: null });
    if (url.split("?")[0] === CONVERSATIONS_PATH)
      return Response.json({ conversations: [], nextCursor: null });
    return Response.json({});
  }) as unknown as typeof fetch;
}

/** The screen under a router, with the person's conversation list already read, as the sidebar keeps it. */
function draw(screen: () => ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            id: "pause-channel",
            name: "Quarterly report",
            agentIds: ["finance-agent"],
            threadId: THREAD,
            active: true,
            lastMessageAt: "2026-12-17T09:00:00Z",
            summary: null,
            lastMessage: "Which quarter?",
            lastMessageAgentId: "finance-agent",
            createdAt: "2026-12-17T08:50:00Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: screen }),
      createRoute({
        getParentRoute: () => root,
        path: "/channel/$channelId",
        component: () => <p>The conversation</p>,
      }),
    ]),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

test("a yes or no pause is answered on its Needs you row with the same buttons", async () => {
  requests = [confirmation];
  serving();
  const { view } = draw(() => <BotNeedsYou agentId="finance-agent" />);
  expect(await view.findByText("Archive last quarter's drafts?")).toBeTruthy();
  // A question to this one pause: no standing answer, so no menu of them.
  expect(view.getByRole("button", { name: "Deny" })).toBeTruthy();
  expect(view.queryByRole("button", { name: /^More for / })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Allow" }));
  await waitFor(() =>
    expect(sent).toContainEqual({
      path: `${APPROVALS_PATH}/pause-confirm/decide`,
      body: { decision: "allow_once" },
    }),
  );
});

test("a pause that asks for an answer opens its conversation, where the form is", async () => {
  requests = [question];
  serving();
  const { view, router } = draw(() => <BotNeedsYou agentId="finance-agent" />);
  const answer = await view.findByRole("button", {
    name: "Answer: Which report?",
  });
  // No Allow on a question to fill in: the answer is the form, on its card.
  expect(view.queryByRole("button", { name: "Allow" })).toBeNull();
  fireEvent.click(answer);
  await view.findByText("The conversation");
  expect(router.state.location.pathname).toBe("/channel/pause-channel");
  expect(sent).toHaveLength(0);
});

test("a pause past its time offers only Deny on its row", async () => {
  requests = [tooLate];
  serving();
  const { view } = draw(() => <BotNeedsYou agentId="finance-agent" />);
  expect(await view.findByText("Send the reminder now?")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Allow" })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Deny" }));
  await waitFor(() =>
    expect(sent).toContainEqual({
      path: `${APPROVALS_PATH}/pause-late/decide`,
      body: { decision: "deny" },
    }),
  );
});

/** A pause with the steps the Bot proposed, as the server puts them on the action's arguments. */
const plan = pause(
  "pause-plan",
  {
    id: "int_plan",
    reason: "confirmation",
    message: "Shall I go ahead with these steps?",
  },
  {
    args: {
      value: {
        steps: [
          { description: "Pick a date", status: "enabled" },
          { description: "Book the room", status: "enabled" },
        ],
      },
    },
  },
);
const STEPS = "Pick a date (enabled)\nBook the room (enabled)";

test("what the Bot sent with its question is on its row, as a tool's arguments are", async () => {
  for (const screen of [
    () => <BotNeedsYou agentId="finance-agent" />,
    () => <WaitingForYou />,
  ]) {
    requests = [plan];
    serving();
    const { view } = draw(screen);
    const details = await view.findByLabelText("What the Bot sent");
    expect(details.querySelector("dt")?.textContent).toBe("Steps");
    expect(details.querySelector("dd")?.textContent).toBe(STEPS);
    cleanup();
  }
});

test("the list of what waits names the Bot and its question, answered the same way", async () => {
  requests = [confirmation, question];
  serving();
  const { view } = draw(() => <WaitingForYou />);
  expect(
    await view.findByText("Ledger asks: Archive last quarter's drafts?"),
  ).toBeTruthy();
  expect(view.getByText("Ledger asks: Which report?")).toBeTruthy();
  expect(view.getAllByRole("button", { name: "Allow" })).toHaveLength(1);
  expect(
    view.getByRole("button", { name: "Answer: Which report?" }),
  ).toBeTruthy();
});
