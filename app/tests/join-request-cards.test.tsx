import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { APPROVAL_CHOICES } from "@openbot/shared/approval-choices";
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
  JOIN_CALLS,
  type JoinCall,
  LINKED,
  MESSAGE,
  waitingJoinRequests,
} from "./join-request-cards.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * Requests to join an organization, drawn in the conversation by their own cards, live and after a
 * reload from what the server wrote: an admin's list of requests, letting somebody in and turning
 * somebody down (each waiting on the person with who it is and their status before and after, then
 * as what came of it), one somebody else already answered, and a member's own ask, which never names
 * the organization, waiting or sent. The same calls are drawn in a real browser by
 * join-request-cards-layout.test.tsx.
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
        requests: waitingJoinRequests(),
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

function messagesOf(calls: readonly JoinCall[]): Message[] {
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

function draw(scene: JoinCall["scene"]) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(JOIN_CALLS.filter((call) => call.scene === scene))}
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
  ...container.querySelectorAll<HTMLElement>("figure[data-settings-card]"),
];

test("an admin's requests to join: listed with who and what they wrote, let in and turned down with the status before and after, and one already answered", async () => {
  const view = draw("admin");
  const region = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  // Who, and what letting them in does, before anything is done; asked every time.
  expect(
    region.querySelector('[data-slot="join-request-approval"]'),
  ).toBeTruthy();
  expect(
    region.querySelector('[data-join-person="sam.ortiz@northwind.example"]'),
  ).toBeTruthy();
  expect(
    region.querySelector('[data-setting="Status"] [data-value="after"]')
      ?.textContent,
  ).toBe("Member");
  expect(
    within(region).queryByRole("radio", {
      name: APPROVAL_CHOICES.allow_always.label,
    }),
  ).toBeNull();

  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual([
    "done",
    "done",
    "done",
    "refused",
  ]);
  const [list, approved, declined, refused] = cards;
  if (!list || !approved || !declined || !refused)
    throw new Error("a card is missing");
  // The list: one row each, a message quoted, linked to where they're answered.
  expect(
    within(list).getByRole("list", { name: "Requests" }).querySelectorAll("li")
      .length,
  ).toBe(2);
  expect(
    list.querySelectorAll('[data-slot="join-request-message"]').length,
  ).toBe(1);
  expect(
    within(list)
      .getByRole("link", { name: /Organization settings/ })
      .getAttribute("href"),
  ).toBe("/settings/organization#join-requests");
  // Let in: who, and their status before and after.
  expect(
    approved.querySelector('[data-join-person="sam.ortiz@northwind.example"]'),
  ).toBeTruthy();
  expect(
    approved.querySelector('[data-setting="Status"] [data-value="after"]')
      ?.textContent,
  ).toBe("Member");
  // Turned down, named by their address where they have no name.
  expect(
    declined.querySelector('[data-join-person="ana.lima@northwind.example"]'),
  ).toBeTruthy();
  expect(
    declined.querySelector('[data-setting="Status"] [data-value="after"]')
      ?.textContent,
  ).toBe("Turned down");
  // Already answered: the server's reason, and nothing changed.
  expect(
    within(refused).getByText("This request was already answered."),
  ).toBeTruthy();
});

test("a member's own ask shows what they wrote and that it was sent, and never the organization, waiting or sent", async () => {
  const view = draw("member");
  const waiting = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(
    waiting.querySelector('[data-slot="request-to-join-approval"]'),
  ).toBeTruthy();
  const cards = cardsOf(view.container);
  expect(cards.map((card) => card.dataset.state)).toEqual(["done"]);
  const [sent] = cards;
  if (!sent) throw new Error("no card for the ask");
  expect(
    sent.querySelector('[data-slot="join-request-message"]')?.textContent,
  ).toBe(`“${MESSAGE}”`);
  expect(within(sent).getByRole("status")).toBeTruthy();
  // Nothing about the organization on either card: only the person's own words to their Bot hold it.
  const drawn = [
    ...view.container.querySelectorAll(
      "figure[data-settings-card], [data-slot=decision-card]",
    ),
  ]
    .map((one) => one.textContent ?? "")
    .join(" ");
  expect(drawn).toContain(MESSAGE);
  expect(drawn).not.toContain(LINKED);
});
