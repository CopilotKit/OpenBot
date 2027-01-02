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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  NOT_RUNNING_REFUSAL,
  TASKS_CALLS,
  type TasksCall,
  type TasksScene,
  tasksWaitingRequests,
  WRITER,
} from "./settings-tool-cards-tasks-list.calls";
import { settleReactWork } from "./settle-react-work";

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
      // The new design, where a test turns it on for the organization in use.
      if (url.pathname.endsWith("/deployment"))
        return Response.json({
          edition: "team",
          api: ["v2"],
          redesign: newDesign,
        });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

/** Whether getDeployment offers the new design; on only for the Inbox tests below. */
let newDesign = false;

afterEach(() => {
  cleanup();
  queryClient.clear();
  newDesign = false;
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

test("in today's design the requests read waiting first, then Later, each opening its conversation, and the card opens Tasks", async () => {
  const view = draw("inbox-requests");
  await view.findByRole("region", { name: "Later" });
  const [card] = cardsOf(view.container);
  if (!card) throw new Error("no card");
  expect(
    [...card.querySelectorAll("[data-request]")].map((row) => [
      row.getAttribute("data-request"),
      row.getAttribute("data-request-place"),
    ]),
  ).toEqual([
    ["rq-send", "review"],
    ["rq-region", "later"],
  ]);
  const open = within(card).getAllByRole("button", { name: "Open" });
  expect(open.map((link) => link.getAttribute("href"))).toEqual([
    "/channel/channel-rq-send",
    "/channel/channel-rq-region",
  ]);
  // Answering is never a Bot's: the card offers no answer of its own.
  expect(within(card).queryByRole("button", { name: /Allow|Deny/ })).toBeNull();
  expect(footLink(card)).toBe("/chief-of-staff/tasks");
});

test("in today's design a put off waits with its before and after, then the request reads Later", async () => {
  const view = draw("inbox-later");
  await view.findByText("Where it stands");
  const [done] = cardsOf(view.container);
  expect(done?.getAttribute("data-state")).toBe("done");
  expect(
    done
      ?.querySelector("[data-request-now] [data-request]")
      ?.getAttribute("data-request-place"),
  ).toBe("later");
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

/* ------------------------------------------------------------------------------------------------
 * Inbox's jobs, asked of a Bot, where the new design is on (getDeployment's `redesign` for the
 * organization in use). Each change ends with the entry or request as Inbox now reads it, and the
 * card's link opens Inbox, on the entry's own row while it is still listed.
 * --------------------------------------------------------------------------------------------- */

/** The card's link at its foot, as a decoded address. */
const footLink = (card: HTMLElement) =>
  decodeURIComponent(
    card.querySelector("[data-screen-link]")?.getAttribute("href") ?? "",
  );

/** Draw a scene where the new design is on, once the app knows it is. */
async function drawInbox(scene: TasksScene) {
  newDesign = true;
  setCurrentOrganization("default");
  const view = draw(scene);
  await waitFor(() => {
    const links = [...view.container.querySelectorAll("[data-screen-link]")];
    expect(links.length).toBeGreaterThan(0);
    for (const link of links)
      expect(link.getAttribute("href")).toStartWith("/inbox");
  });
  return view;
}

test("dismiss waits with its before and after, then the finding reads Dismissed, and the card opens Inbox", async () => {
  const view = await drawInbox("inbox-dismiss");
  const waiting = await waitingCard(view);
  expect(waiting.getAllByTestId("before-after").length).toBe(1);
  const [done] = cardsOf(view.container);
  if (!done) throw new Error("no card");
  expect(done.getAttribute("data-state")).toBe("done");
  const now = done.querySelector("[data-entry-now]");
  expect(now?.getAttribute("data-entry-now")).toBe("item:i-westlake");
  expect(
    now?.querySelector("[data-entry-place]")?.getAttribute("data-entry-place"),
  ).toBe("dismissed");
  expect(within(done).getAllByTestId("before-after").length).toBe(1);
  // No longer on the list, so Inbox opens as it is, not on its row.
  expect(footLink(done)).toBe("/inbox");
});

test("restore brings the finding back to For review, and the card opens Inbox on its row", async () => {
  const view = await drawInbox("inbox-restore");
  const [done] = cardsOf(view.container);
  if (!done) throw new Error("no card");
  expect(
    done
      .querySelector("[data-entry-now] [data-entry-place]")
      ?.getAttribute("data-entry-place"),
  ).toBe("review");
  expect(footLink(done)).toBe("/inbox?entry=item:i-westlake");
});

test("Later and Bring back each show what moved, from before and after alone, and the request with Open to its conversation", async () => {
  for (const [scene, place] of [
    ["inbox-later", "later"],
    ["inbox-bring-back", "review"],
  ] as const) {
    const view = await drawInbox(scene);
    const [done] = cardsOf(view.container);
    if (!done) throw new Error("no card");
    // The server sent no rows of its own; the card makes the one its before and after say.
    expect(within(done).getAllByTestId("before-after").length).toBe(1);
    const row = done.querySelector("[data-request-now] [data-request-place]");
    expect(row?.getAttribute("data-request-place")).toBe(place);
    expect(
      within(done).getByRole("button", { name: "Open" }).getAttribute("href"),
    ).toBe("/channel/channel-rq-region");
    cleanup();
    queryClient.clear();
  }
});

test("what waits on the person reads For review first, then Later", async () => {
  const view = await drawInbox("inbox-requests");
  const [card] = cardsOf(view.container);
  if (!card) throw new Error("no card");
  const parts = [...card.querySelectorAll("section")];
  expect(
    parts.map((part) =>
      [...part.querySelectorAll("[data-request-place]")].map((row) =>
        row.getAttribute("data-request-place"),
      ),
    ),
  ).toEqual([["review"], ["later"]]);
  expect(footLink(card)).toBe("/inbox");
});

test("what was dismissed lists each with its day, read from the server's day, and opens nothing on its own", async () => {
  const view = await drawInbox("inbox-history");
  const [card] = cardsOf(view.container);
  if (!card) throw new Error("no card");
  const rows = [...card.querySelectorAll<HTMLElement>("[data-entry]")];
  expect(rows.map((row) => row.getAttribute("data-entry-place"))).toEqual([
    "dismissed",
    "dismissed",
  ]);
  // Each day is the entry's against the server's day, never this machine's clock, so it holds any day.
  expect(rows.map((row) => row.getAttribute("data-entry-day"))).toEqual([
    "today",
    "yesterday",
  ]);
  expect(within(card).queryByRole("button", { name: "Open" })).toBeNull();
});

test("open shows the entry with Open to its source in its own app, in a new tab", async () => {
  const view = await drawInbox("inbox-open");
  const [card] = cardsOf(view.container);
  if (!card) throw new Error("no card");
  const open = within(card).getByRole("button", { name: "Open" });
  expect(open.getAttribute("href")).toBe(
    "https://mail.google.com/mail/u/0/#inbox/westlake",
  );
  expect(open.getAttribute("target")).toBe("_blank");
  expect(footLink(card)).toBe("/inbox?entry=item:i-westlake");
});

test("where the new design is off, the same change is said in the Tasks list's words and opens Tasks", async () => {
  const view = draw("inbox-restore");
  await view.findByText("Where it stands");
  const [done] = cardsOf(view.container);
  if (!done) throw new Error("no card");
  expect(footLink(done)).toBe("/chief-of-staff/tasks");
  expect(
    done
      .querySelector("[data-entry-now] [data-entry-place]")
      ?.getAttribute("data-entry-place"),
  ).toBe("review");
});
