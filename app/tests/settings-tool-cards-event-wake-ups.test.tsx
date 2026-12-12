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
  waitingRequests,
} from "./settings-tool-cards-event-wake-ups.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * The events that wake a person's check-in, drawn in the conversation by `manage_event_wake_ups`'s
 * own card, as the Bot's Proactivity tab lists them under Wakes when: a condition set on one waiting
 * on the person with the line it reads now struck through under the line it will read, then the same
 * row once it ran; the list with each switch; a test against recent emails as Add event's Test
 * results reads; a refusal in the server's words; and one removed. The transcript draws the same
 * thing live and from history after a reload, so a card drawn twice from the same messages is the
 * same card.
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

const switchOf = (row: Element | null | undefined) =>
  row?.querySelector("[data-switch-look]")?.getAttribute("data-switch-look");

test("a condition set on an event waits on the person as the row will read, then reads as Wakes when's row, and the rest read as Proactivity and Add event draw them", async () => {
  const view = draw(CALLS);
  const waiting = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  const body = waiting.querySelector("[data-event-wake-ups-approval=change]");
  expect(body).toBeTruthy();
  // The line it will read, and the line it reads now struck through under it.
  expect(body?.querySelector("[data-row=wake-up]")?.textContent).toContain(
    "A new email arrives in Gmail · only emails from my boss, Priya Nair",
  );
  expect(body?.querySelector("[data-was]")?.textContent).toBe(
    "A new email arrives in Gmail",
  );

  await view.findByText("Event changed");
  const [list, changed, tested, refused, removed] = cardsOf(view.container);
  expect(
    [list, changed, tested, refused, removed].map(
      (card) => card?.dataset.state,
    ),
  ).toEqual(["done", "done", "done", "refused", "done"]);

  // Every event that wakes it, each with its switch: the Slack one is off.
  const rows = list?.querySelectorAll("[data-row=wake-up]") ?? [];
  expect(rows.length).toBe(2);
  expect([...rows].map(switchOf)).toEqual(["on", "off"]);
  expect(
    within(list as HTMLElement)
      .getByText("Open Proactivity")
      .closest("a")
      ?.getAttribute("href"),
  ).toBe("/bots/bot-scout/proactivity");

  // Changed: the new line, the old one struck through, the switch still on.
  const row = changed?.querySelector("[data-wake-up=ewu-gmail]");
  expect(row?.textContent).toContain("only emails from my boss");
  expect(row?.querySelector("[data-was]")).toBeTruthy();
  expect(switchOf(row)).toBe("on");

  // Tested: which of the last emails would wake it, read from Gmail.
  const results = within(tested as HTMLElement).getByRole("region", {
    name: "Test results",
  });
  expect(
    [...results.querySelectorAll("[data-row=test-event]")].map((one) =>
      one.getAttribute("data-would-wake"),
    ),
  ).toEqual(["true", "false"]);

  // Refused in the server's own words, and nothing drawn as changed.
  expect(within(refused as HTMLElement).getByRole("status").textContent).toBe(
    "That's already how it is: nothing to change.",
  );

  // Removed: the row it was, with no switch left to turn.
  const gone = removed?.querySelector("[data-wake-up=ewu-slack]");
  expect(gone).toBeTruthy();
  expect(gone?.querySelector("[data-switch-look]")).toBeNull();
});

test("a change still running says what it is, and a card drawn again from history is the same card", async () => {
  const live = draw([
    {
      id: "call-running",
      ask: "Only wake Scout for emails from my boss.",
      tool: "manage_event_wake_ups",
      args: { action: "change", eventWakeUpId: "ewu-gmail", condition: "x" },
      state: "running",
    },
  ]);
  await live.findByText("Change an event that wakes it");
  expect(cardsOf(live.container)[0]?.dataset.state).toBe("running");
  cleanup();
  queryClient.clear();

  const finished = CALLS.filter((call) => call.state !== "waiting");
  const markup = (container: HTMLElement) =>
    cardsOf(container).map((card) =>
      card.outerHTML.replace(/_r_[0-9a-z]+_/g, "_r_"),
    );
  const first = draw(finished);
  await first.findByText("Event removed");
  const before = markup(first.container);
  cleanup();
  queryClient.clear();
  const again = draw(finished);
  await again.findByText("Event removed");
  expect(markup(again.container)).toEqual(before);
  expect(before.length).toBe(finished.length);
});
