import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { ownToolLabel } from "@openbot/shared/tool-name";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { LookCard, type LookCardArgs } from "@/components/tasks-list/look-card";
import type { TaskListEntry, TaskListPage } from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { problemResponse } from "./bots-api";
import { ORGANIZATION_PATH } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * The card the Chief of Staff posts in its conversation when a look raised something
 * (`openbot_look_raised`, said by the server in the server). It is drawn from
 * the call recorded in the conversation, so a reload draws it again, and each thing it raised is read
 * on the Tasks list as it stands now: one done since is under Done, one a Bot took on is Being
 * handled. The server is faked at the HTTP edge with the answers api/openapi/tasks.yaml gives.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const PEOPLE = `${ORGANIZATION_PATH}/people/me`;
const INBOX = { id: "inbox", name: "Inbox", avatarSeed: null, role: "holder" };

function entry(given: Partial<TaskListEntry> & { id: string }): TaskListEntry {
  return {
    kind: "item",
    sourceId: given.id,
    state: "needs_you",
    speed: "today",
    rank: 1,
    title: given.id,
    detail: null,
    ask: "Decision",
    bots: [INBOX],
    taskId: null,
    conversationId: null,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: "2026-12-09T21:48:00Z",
    updatedAt: "2026-12-09T21:48:00Z",
    doneAt: null,
    ...given,
  } as TaskListEntry;
}

function serving(list: TaskListPage | null) {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(
      String(input instanceof Request ? input.url : input),
      "http://x",
    );
    if (url.pathname === `${PEOPLE}/task-list` && list)
      return Response.json(list);
    return problemResponse(404, "not served");
  }) as typeof fetch;
}

async function draw(children: ReactNode) {
  const rootRoute = createRootRoute({ component: () => children });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const LOOK: LookCardArgs = {
  lookId: "run_948",
  wake: "schedule",
  event: null,
  at: "2026-12-09T21:48:00Z",
  raised: [
    {
      entryId: "item:1",
      title: "The board deck has no numbers",
      speed: "now",
      bots: [INBOX],
    },
    {
      entryId: "item:2",
      title: "Lunch moved to Thursday",
      speed: "today",
      bots: [INBOX],
    },
    {
      entryId: "item:3",
      title: "Reply to the venue",
      speed: "today",
      bots: [INBOX],
    },
  ],
  more: 2,
};

test("a look's card says what woke it and lists what it raised, Now first, read on the Tasks list as it stands now", async () => {
  serving({
    entries: [
      entry({
        id: "item:1",
        title: "The board deck has no numbers",
        speed: "now",
      }),
      entry({
        id: "item:2",
        title: "Lunch moved to Thursday",
        state: "being_handled",
      }),
      // item:3 was done since, and has left the list.
    ],
    counts: { needsYou: 1, beingHandled: 1, done: 0, now: 1 },
    nextCursor: null,
  } as TaskListPage);
  const view = await draw(<LookCard args={LOOK} />);
  const card = (await view.findByText("The board deck has no numbers")).closest(
    "[data-slot=look-card]",
  ) as HTMLElement;
  await waitFor(() => expect(card.getAttribute("data-state")).toBe("posted"));
  expect(card.getAttribute("data-look")).toBe("run_948");
  const parts = within(card);
  // What woke it, and how many it found, the ones on the Tasks list only included.
  expect(card.textContent).toContain("Scheduled look");
  expect(parts.getByText("Found 5 things")).toBeTruthy();
  // Each in its part, as it stands now.
  const needsYou = parts.getByRole("region", { name: "Needs you" });
  expect(
    needsYou.querySelector("[data-entry='item:1']")?.textContent,
  ).toContain("Now");
  const handled = parts.getByRole("region", { name: "Being handled" });
  expect(handled.querySelector("[data-entry='item:2']")).toBeTruthy();
  const done = parts.getByRole("region", { name: "Done" });
  expect(
    done.querySelector("[data-entry='item:3']")?.getAttribute("data-state"),
  ).toBe("cleared");
  // The rest are on the Tasks list, one press away.
  expect(
    parts.getByRole("button", { name: "Open Tasks" }).getAttribute("href"),
  ).toBe("/chief-of-staff/tasks");
});

/*
 * In the new design the list is the Inbox: a look's card and the morning brief's say its parts in its
 * words (For review, In progress, Done today) and open it, as everywhere else the new design names
 * where something stands (listWords). The old design's card, above, keeps the Tasks list's.
 */
test("in the new design a look's card names its parts as the Inbox does and opens Inbox", async () => {
  setCurrentOrganization("default");
  queryClient.setQueryData(deploymentKeys.redesign("default"), true);
  serving({
    entries: [
      entry({ id: "item:1", title: "The board deck has no numbers" }),
      entry({
        id: "item:2",
        title: "Lunch moved to Thursday",
        state: "being_handled",
      }),
    ],
    counts: { needsYou: 1, beingHandled: 1, done: 0, now: 0 },
    nextCursor: null,
  } as TaskListPage);
  const view = await draw(<LookCard args={LOOK} />);
  const card = (await view.findByText("The board deck has no numbers")).closest(
    "[data-slot=look-card]",
  ) as HTMLElement;
  await waitFor(() => expect(card.getAttribute("data-state")).toBe("posted"));
  const parts = within(card);
  expect(parts.getByRole("region", { name: "For review" })).toBeTruthy();
  expect(parts.getByRole("region", { name: "In progress" })).toBeTruthy();
  expect(parts.getByRole("region", { name: "Done today" })).toBeTruthy();
  expect(parts.queryByRole("region", { name: "Needs you" })).toBeNull();
  expect(
    parts.getByRole("button", { name: "Open Inbox" }).getAttribute("href"),
  ).toBe("/inbox");
  setCurrentOrganization(undefined);
});

/*
 * Found in dogfooding (11 Dec 2026): a card named a task, the task's Bot then asked the person a
 * question, and the Tasks list showed the question in the task's place. Looked up by the task's own
 * id, the card found nothing and put the task under Done, "No longer on your list", while the Bot
 * waited on the person. What stands for the task now is what its run asks with.
 */
test("a task whose Bot now waits on the person's answer stays under Needs you, opening where it is answered", async () => {
  serving({
    entries: [
      entry({
        id: "question:q1",
        kind: "question",
        ask: "question",
        speed: "now",
        title: "Which quarter should the forecast cover?",
        taskId: "t1",
        conversationId: "conv_forecast",
      }),
      entry({
        id: "approval:a2",
        kind: "approval",
        ask: "approval",
        title: "Send the renewal to Dana",
        taskId: "t2",
        conversationId: "conv_renewal",
      }),
    ],
    counts: { needsYou: 2, beingHandled: 0, done: 0, now: 1 },
    nextCursor: null,
  } as TaskListPage);
  const view = await draw(
    <LookCard
      args={{
        ...LOOK,
        raised: [
          {
            entryId: "task:t1",
            title: "Draft the Q3 forecast",
            speed: "today",
            bots: [INBOX],
          },
          {
            entryId: "task:t2",
            title: "Renew Acme",
            speed: "today",
            bots: [INBOX],
          },
        ],
        more: 0,
      }}
    />,
  );
  const card = (
    await view.findByText("Which quarter should the forecast cover?")
  ).closest("[data-slot=look-card]") as HTMLElement;
  await waitFor(() => expect(card.getAttribute("data-state")).toBe("posted"));
  const needsYou = within(card).getByRole("region", { name: "Needs you" });
  const forecast = needsYou.querySelector(
    "[data-entry='task:t1']",
  ) as HTMLElement;
  expect(forecast.getAttribute("data-current")).toBe("question:q1");
  expect(
    within(forecast).getByRole("button", { name: "Open" }).getAttribute("href"),
  ).toBe("/channel/conv_forecast");
  const renewal = needsYou.querySelector(
    "[data-entry='task:t2']",
  ) as HTMLElement;
  expect(renewal.getAttribute("data-current")).toBe("approval:a2");
  expect(
    within(renewal).getByRole("button", { name: "Open" }).getAttribute("href"),
  ).toBe("/channel/conv_renewal");
  expect(within(card).queryByRole("region", { name: "Done" })).toBeNull();
});

test("a card whose Tasks list can't be read still lists what the look raised", async () => {
  serving(null);
  const view = await draw(
    <LookCard
      args={{
        ...LOOK,
        wake: "event",
        // As the server records it: the event's words, which name its app.
        event: { app: "Gmail", name: "A new email arrives in Gmail" },
        more: 0,
      }}
    />,
  );
  const card = (await view.findByText("Reply to the venue")).closest(
    "[data-slot=look-card]",
  ) as HTMLElement;
  expect(card.textContent).toContain("A new email arrives in Gmail");
  expect(card.textContent).not.toContain("in Gmail in Gmail");
  const needsYou = within(card).getByRole("region", { name: "Needs you" });
  expect(needsYou.querySelectorAll("[data-entry]").length).toBe(3);
});

test("a card recorded with the event's identifier still says it in plain words", async () => {
  serving(null);
  const view = await draw(
    <LookCard
      args={{
        ...LOOK,
        wake: "event",
        event: { app: "composio-gmail", name: "GMAIL_NEW_GMAIL_MESSAGE" },
        more: 0,
      }}
    />,
  );
  const card = (await view.findByText("Reply to the venue")).closest(
    "[data-slot=look-card]",
  ) as HTMLElement;
  expect(card.textContent).toContain("A new email arrives in Gmail");
  expect(card.textContent).not.toMatch(/GMAIL_|composio/i);
});

test("a card's event that names no app of the one rule still never shows an identifier", async () => {
  serving(null);
  const view = await draw(
    <LookCard
      args={{
        ...LOOK,
        wake: "event",
        event: { app: "github", name: "issue_comment.created" },
        more: 0,
      }}
    />,
  );
  const card = (await view.findByText("Reply to the venue")).closest(
    "[data-slot=look-card]",
  ) as HTMLElement;
  expect(card.textContent).toContain("GitHub");
  expect(card.textContent).not.toContain("issue_comment");
  const needsYou = within(card).getByRole("region", { name: "Needs you" });
  expect(needsYou.querySelectorAll("[data-entry]").length).toBe(3);
});

test("the card's step reads as words in the conversation", () => {
  expect(ownToolLabel("openbot_look_raised")).toBe("What the look found");
});
