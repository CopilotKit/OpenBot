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
  type SharingCall,
  waitingRequests,
} from "./settings-tool-cards-bot-sharing.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * Bot Admin's sharing done by asking a Bot (`manage_bot_sharing`, `bot_shared_conversations`), drawn
 * by their own cards: the change waiting with its before and after, then the two sharing switches as
 * they stand, someone's own level, and the shared conversations. The transcript draws the same live
 * and from history after a reload, so this is both.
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

function messagesOf(calls: readonly SharingCall[]): Message[] {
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

function draw(ids: readonly string[]) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(CALLS.filter((call) => ids.includes(call.id)))}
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
  ...container.querySelectorAll<HTMLElement>("[data-slot=bot-card]"),
];

const checked = (switchEl: HTMLElement) =>
  switchEl.getAttribute("aria-checked");

test("turning on Share conversations waits with Off to On, then draws both switches as they stand, and says the person gave themselves access", async () => {
  const view = draw([
    "call-sharing-read",
    "call-sharing-update-waiting",
    "call-sharing-update-done",
    "call-sharing-refused",
  ]);
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  expect(waiting.getAllByTestId("before-after").length).toBeGreaterThan(0);
  await view.findAllByRole("link", { name: /Open sharing/ });
  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "done",
    "done",
    "refused",
  ]);
  const [read, update] = cards.map((card) => within(card));
  expect(
    checked(
      read?.getByRole("switch", { name: "Share conversations" }) as HTMLElement,
    ),
  ).toBe("false");
  expect(
    checked(
      update?.getByRole("switch", {
        name: "Share conversations",
      }) as HTMLElement,
    ),
  ).toBe("true");
  expect(
    checked(
      update?.getByRole("switch", { name: "Share learning" }) as HTMLElement,
    ),
  ).toBe("false");
  expect(update?.getAllByTestId("before-after")).toHaveLength(1);
  expect(update?.getByRole("note")).toBeTruthy();
  expect(
    update?.getByRole("link", { name: /Open sharing/ }).getAttribute("href"),
  ).toBe("/bots/bot-atlas#sharing");
});

test("one person's level is drawn as their row, with the change before and after", async () => {
  const view = draw(["call-sharing-set-for-done"]);
  await view.findByRole("link", { name: /Open sharing/ });
  const [card] = cardsOf(view.container);
  expect(card?.dataset.state).toBe("done");
  const inside = within(card as HTMLElement);
  expect(inside.getAllByTestId("before-after")).toHaveLength(1);
  expect(inside.queryByRole("note")).toBeNull();
});

test("the shared conversations list, a join and keeping one private each open where they belong", async () => {
  const view = draw([
    "call-shared-list",
    "call-shared-join",
    "call-shared-private",
  ]);
  await view.findByRole("link", { name: /Open shared conversations/ });
  const [list, join, kept] = cardsOf(view.container).map((card) =>
    within(card),
  );
  expect(
    list
      ?.getByRole("link", { name: /Open shared conversations/ })
      .getAttribute("href"),
  ).toBe("/bots/bot-atlas#shared-conversations");
  expect(
    join?.getByRole("link", { name: /Open conversation/ }).getAttribute("href"),
  ).toBe("/group/conv-q3");
  expect(
    kept?.getByRole("link", { name: /Open conversation/ }).getAttribute("href"),
  ).toBe("/group/conv-budget");
});
