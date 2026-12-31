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
import { settleReactWork } from "./settle-react-work";
import {
  NOT_RUNNING_REFUSAL,
  TASKS_CALLS,
  type TasksCall,
  type TasksScene,
  tasksWaitingRequests,
  WRITER,
} from "./settings-tool-cards-tasks-list.calls";

/**
 * `manage_tasks_list`'s card in the conversation (settings MCP v4, slice B): the Tasks list read in
 * its three parts, and a stop, a try again and a reopen each waiting on the person with the task's
 * before and after, then the task as its own row reads it once made, with Open to its conversation.
 * A second stop is refused in the route's own sentence. The transcript draws the same thing live and
 * from history after a reload, so this is both. The same calls are drawn in a real browser, beside the
 * task rows they change, by settings-tool-cards-tasks-list-layout.test.tsx.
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
        requests: tasksWaitingRequests(),
      });
      if (approvals) return approvals;
      if (url.pathname.endsWith("/agents"))
        return Response.json({ agents: [WRITER] });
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

function messagesOf(calls: readonly TasksCall[]): Message[] {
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

function draw(scene: TasksScene) {
  const root = createRootRoute({
    component: () => (
      <ChatTranscript
        busy={false}
        messages={messagesOf(
          TASKS_CALLS.filter((call) => call.scene === scene),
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

test("the list reads in the Tasks tab's three parts, each entry with what it asks, and opens Tasks", async () => {
  const view = draw("tasks-read");
  await view.findByRole("region", { name: "Needs you" });
  const [card] = cardsOf(view.container);
  if (!card) throw new Error("no card");
  expect(card.querySelectorAll("[data-entry-state=needs_you]").length).toBe(2);
  expect(card.querySelectorAll("[data-entry-state=being_handled]").length).toBe(
    1,
  );
  expect(card.querySelectorAll("[data-entry-state=done]").length).toBe(1);
  expect(
    within(card).getByRole("region", { name: "Being handled" }),
  ).toBeTruthy();
  expect(within(card).getByRole("region", { name: "Done" })).toBeTruthy();
  const tasks = within(card).getByRole("link", { name: /Open Tasks/ });
  expect(tasks.getAttribute("href")).toBe("/chief-of-staff/tasks");
});

test("a stop waits with the task's before and after, then the task reads Stopped as its row does; a second stop says why not", async () => {
  const view = draw("tasks-stop");
  const waiting = await waitingCard(view);
  expect(waiting.getAllByTestId("before-after").length).toBe(1);

  const now = await view.findByText("Where it stands");
  const [stopped, refused] = cardsOf(view.container);
  if (!stopped || !refused) throw new Error("no cards");
  expect(now).toBeTruthy();
  const row = stopped.querySelector("[data-task-state]");
  expect(row?.getAttribute("data-task-state")).toBe("stopped");
  expect(stopped.getAttribute("data-state")).toBe("done");
  const open = within(stopped).getByRole("button", { name: "Open" });
  expect(open.getAttribute("href")).toBe("/channel/channel-t-report");

  expect(refused.getAttribute("data-state")).toBe("refused");
  expect(within(refused).getByRole("alert").textContent).toBe(
    NOT_RUNNING_REFUSAL,
  );
  expect(refused.querySelector("[data-task-state]")).toBeNull();
});

test("a try again waits, then the task reads Working with its running dot", async () => {
  const view = draw("tasks-retry");
  const waiting = await waitingCard(view);
  expect(waiting.getAllByTestId("before-after").length).toBe(1);
  await view.findByText("Where it stands");
  const [done] = cardsOf(view.container);
  const row = done?.querySelector("[data-task-state]");
  expect(row?.getAttribute("data-task-state")).toBe("working");
  expect(row?.querySelector(".animate-pulse")).not.toBeNull();
});

test("the requests read as the dock lists them, waiting then Later, each opening its conversation", async () => {
  const view = draw("requests-read");
  await view.findByRole("region", { name: "Waiting" });
  const [card] = cardsOf(view.container);
  if (!card) throw new Error("no card");
  expect(
    [...card.querySelectorAll("[data-request]")].map((row) => [
      row.getAttribute("data-request"),
      row.getAttribute("data-request-state"),
    ]),
  ).toEqual([
    ["r-send", "waiting"],
    ["r-drafts", "later"],
  ]);
  expect(within(card).getByRole("region", { name: "Later" })).toBeTruthy();
  const open = within(card).getAllByRole("button", { name: "Open" });
  expect(open.map((link) => link.getAttribute("href"))).toEqual([
    "/channel/channel-r-send",
    "/channel/channel-r-drafts",
  ]);
  // Answering is never a Bot's: the card offers no answer of its own.
  expect(within(card).queryByRole("button", { name: /Allow|Deny/ })).toBeNull();
});

test("a put off waits with Waiting before and Later after, then the request reads Later", async () => {
  const view = draw("requests-later");
  const waiting = await waitingCard(view);
  expect(waiting.getAllByTestId("before-after").length).toBe(1);
  await view.findByText("Where it stands");
  const [done] = cardsOf(view.container);
  expect(done?.getAttribute("data-state")).toBe("done");
  expect(
    done
      ?.querySelector("[data-request-now] [data-request]")
      ?.getAttribute("data-request-state"),
  ).toBe("later");
});

test("a bring back reads the request as waiting again", async () => {
  const view = draw("requests-back");
  await view.findByText("Where it stands");
  const [done] = cardsOf(view.container);
  expect(
    done
      ?.querySelector("[data-request-now] [data-request]")
      ?.getAttribute("data-request-state"),
  ).toBe("waiting");
});

test("a reopen waits, then the task is back on the list as open", async () => {
  const view = draw("tasks-reopen");
  const waiting = await waitingCard(view);
  expect(waiting.getAllByTestId("before-after").length).toBe(1);
  await view.findByText("Where it stands");
  const [done] = cardsOf(view.container);
  expect(
    done?.querySelector("[data-task-state]")?.getAttribute("data-task-state"),
  ).toBe("open");
  expect(
    within(done as HTMLElement)
      .getByRole("link", { name: /Open Tasks/ })
      .getAttribute("href"),
  ).toBe("/chief-of-staff/tasks");
});
