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
import { whenWords } from "@/lib/support-access/words";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { settleReactWork } from "./settle-react-work";
import {
  PREVIEW_END,
  SUPPORT_CALLS,
  SUPPORT_REFUSAL,
  type SupportScene,
  supportWaitingRequests,
} from "./settings-tool-cards-support.calls";

/**
 * `manage_support_access`'s card in the conversation: support access read as Admin, Support access
 * shows it; turning it on waiting on the admin with its before and after; turning it on and off once
 * made; and a refusal in the server's words. The transcript draws the same thing live and from
 * history after a reload, so this is both. The same calls are drawn in a real browser by
 * admin-support-access-layout.test.tsx.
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
        requests: supportWaitingRequests(),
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

function messagesOf(scene: SupportScene): Message[] {
  return SUPPORT_CALLS.filter((call) => call.scene === scene).flatMap(
    (call): Message[] => [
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
    ],
  );
}

function draw(scene: SupportScene) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(scene)}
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

const screenLink = (card: HTMLElement) =>
  [...card.querySelectorAll("a")].find(
    (link) => link.getAttribute("href") === "/admin/support-access",
  );

test("a read shows where support access stands and the times it was on, with the screen to open", async () => {
  const view = draw("support-read");
  await view.findByRole("link", { name: /Support access/ });
  const [read] = cardsOf(view.container);
  if (!read) throw new Error("no card");
  expect(read.getAttribute("data-state")).toBe("done");
  expect(
    read
      .querySelector("[data-support-access]")
      ?.getAttribute("data-support-access"),
  ).toBe("on");
  // The grant on now, then the two before it, newest first.
  expect(
    [...read.querySelectorAll("[data-support-grant]")].map((row) =>
      row.getAttribute("data-support-grant"),
    ),
  ).toEqual(["grant_now", "grant_last_week", "grant_last_month"]);
  expect(screenLink(read)).toBeTruthy();
});

test("turning it on waits on the admin with the server's before and after, then shows it on", async () => {
  const view = draw("support-on");
  const waiting = within(
    await view.findByRole("region", { name: "Waiting for your approval" }),
  );
  // The change exactly as the server's preview says: off, then on until the end the server gave.
  // The wording is what's under test: the end is the server's, never this browser's guess.
  expect(waiting.getByTestId("before-after").textContent).toBe(
    `OffOn until ${whenWords(PREVIEW_END)}`,
  );

  await view.findByRole("link", { name: /Support access/ });
  const [made] = cardsOf(view.container);
  if (!made) throw new Error("no card");
  expect(made.getAttribute("data-state")).toBe("done");
  expect(made.querySelector("[data-testid=before-after]")).toBeTruthy();
  expect(
    made
      .querySelector("[data-support-access]")
      ?.getAttribute("data-support-access"),
  ).toBe("on");
  expect(screenLink(made)).toBeTruthy();
});

test("turning it off shows it off; one refused says the server's reason", async () => {
  const view = draw("support-off");
  await view.findByText(SUPPORT_REFUSAL);
  const [off, refused] = cardsOf(view.container);
  if (!off || !refused) throw new Error("no cards");
  expect(off.getAttribute("data-state")).toBe("done");
  expect(
    off
      .querySelector("[data-support-access]")
      ?.getAttribute("data-support-access"),
  ).toBe("off");
  expect(refused.getAttribute("data-state")).toBe("refused");
  expect(within(refused).getByRole("alert").textContent).toBe(SUPPORT_REFUSAL);
});
