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
import { CALLS, type Call } from "./settings-tool-cards-bot-audit.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's audit log and a run's trace, drawn in the conversation by `get_bot_audit_log`'s own card
 * as Bot Admin draws them: each entry in the prototype's words, a trace's totals and its steps with
 * a bar each, and a refusal in the server's words for somebody who isn't one of the organization's
 * admins (refused before anything is read, with no card to approve: it is a read). The transcript
 * draws the same thing live and from history after a reload.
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

test("a page of the audit log, a run's trace and a refusal read as Bot Admin draws them", async () => {
  const view = draw(CALLS);
  await view.findByRole("list", { name: "Steps" });
  const [list, trace, refused] = cardsOf(view.container);
  expect([list, trace, refused].map((card) => card?.dataset.state)).toEqual([
    "done",
    "done",
    "refused",
  ]);

  // The log: who did what, in the prototype's words, and how many more are in Bot Admin.
  const log = list as HTMLElement;
  expect(
    [...log.querySelectorAll('[data-slot="item-title"]')].map((title) =>
      title.textContent?.replace(/\s+/g, " ").trim(),
    ),
  ).toEqual([
    "Omar Haddad started a conversation",
    "Maya Chen changed RevOps from User to Bot admin",
  ]);
  expect(log.querySelector("[data-more]")?.textContent).toBe(
    "9 entries in all. The rest are in Bot Admin.",
  );
  expect(
    within(log)
      .getByRole("link", { name: /Open activity/i })
      .getAttribute("href"),
  ).toBe("/bot-admin/bots/deal-desk/activity");

  // The trace: its totals, then each step in the run's order.
  const run = trace as HTMLElement;
  expect(
    within(within(run).getByRole("list", { name: "Totals" }))
      .getAllByRole("listitem")
      .map((chip) => chip.textContent),
  ).toEqual([
    "7.6 s",
    "6,658 tokens",
    "$0.04",
    "2 model calls",
    "2 tool calls",
  ]);
  expect(
    [...run.querySelectorAll("[data-step]")].map((step) =>
      step.getAttribute("data-step"),
    ),
  ).toEqual(["message", "model"]);

  // Refused in the server's own words, at once: nothing was read and nothing asked to approve.
  expect(within(refused as HTMLElement).getByRole("status").textContent).toBe(
    "Only your organization's admins can see a Bot's audit log and traces.",
  );
  expect(view.queryByRole("button", { name: /Approve|Allow/ })).toBeNull();
});

test("a card drawn again from history is the same card", async () => {
  const markup = (container: HTMLElement) =>
    cardsOf(container).map((card) =>
      card.outerHTML.replace(/_r_[0-9a-z]+_/g, "_r_"),
    );
  const first = draw(CALLS);
  await first.findByRole("list", { name: "Steps" });
  await settleReactWork();
  const before = markup(first.container);
  cleanup();
  queryClient.clear();
  const again = draw(CALLS);
  await again.findByRole("list", { name: "Steps" });
  await settleReactWork();
  expect(markup(again.container)).toEqual(before);
  expect(before.length).toBe(CALLS.length);
});
