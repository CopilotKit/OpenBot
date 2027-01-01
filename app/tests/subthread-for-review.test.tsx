import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import { SidePanelProvider } from "@/components/redesign-shell/side-panel/side-panel";
import { SubthreadList } from "@/components/redesign-shell/subthread-list/subthread-list";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { applyHint } from "@/lib/live/apply-hints";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerBotAttention, answerBotsList, attentionOf } from "./bots-api";
import { ORGANIZATION_PATH, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * FOR REVIEW IN THE NEW DESIGN'S SUBTHREAD LIST, through the list's own components on a stand-in
 * server that answers as the spec says: the person's Tasks list (listTaskListEntries) says what each
 * conversation waits on them for, dismissTaskListEntry takes an entry off their review for them alone
 * (the list leaves it out, listTaskListHistory with view dismissed lists it), and
 * restoreTaskListEntry brings it back. The same dismiss Inbox sends, so one dismiss clears both.
 *
 * For review fills from that data, most pressing first (approval, a reply, an error, a paused run);
 * a Bot's find and what was saved for Later stay out. Dismiss from review takes a row out, Undo puts
 * it back, Restore to review in its menu does too, and a new ask brings it back by itself once the
 * server says what waits changed.
 */
const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
const TASK_LIST = `${ORGANIZATION_PATH}/people/me/task-list`;
const OPS = "bot_ops";
const now = Date.parse("2026-12-31T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

function conversation(id: string, minutes: number) {
  return {
    id,
    name: "Operations",
    botIds: [OPS],
    threadId: `${id}_t`,
    active: true,
    lastMessageAt: ago(minutes),
    summary: id,
    opening: null,
    lastMessage: "Done.",
    lastMessageBotId: OPS,
    lastMessagePersonId: null,
    createdAt: ago(minutes),
    pinned: false,
    pinRank: null,
    archivedAt: null,
    driver: "person",
    lastReadAt: ago(minutes),
    canRename: true,
    task: false,
    work: [],
  };
}

const conversations = [
  conversation("conv_paused", 1),
  conversation("conv_signup", 2),
  conversation("conv_failed", 3),
  conversation("conv_share", 4),
  conversation("conv_finding", 5),
  conversation("conv_later", 6),
  conversation("conv_calm", 7),
];

function entry(
  id: string,
  conversationId: string,
  given: Partial<TaskListEntry> = {},
): TaskListEntry {
  const at = ago(10);
  return {
    id,
    kind: id.slice(0, id.indexOf(":")),
    sourceId: id.slice(id.indexOf(":") + 1),
    state: "needs_you",
    speed: "today",
    rank: 1,
    title: `About ${conversationId}`,
    detail: null,
    ask: "question",
    bots: [{ id: OPS, name: "Operations", role: "holder" }],
    taskId: null,
    conversationId,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: at,
    updatedAt: at,
    doneAt: null,
    pausedRun: null,
    feedback: null,
    later: null,
    ...given,
  } as TaskListEntry;
}

/** What waits on the person, in the server's own rank, which is not the design's order. */
const waiting: TaskListEntry[] = [
  entry("card:paused_run", "conv_paused", {
    ask: "decision",
    pausedRun: { id: "a".repeat(32) } as TaskListEntry["pausedRun"],
  }),
  entry("question:signup", "conv_signup", {
    title: "Which plan should the signup page lead with?",
  }),
  entry("task:failed", "conv_failed", { ask: "retry" }),
  entry("approval:share", "conv_share", {
    ask: "approval",
    title: "Share the report with Marketing",
  }),
  // A Bot's find is worked on from Inbox: it marks no subthread.
  entry("item:finding", "conv_finding", { ask: "decision" }),
  // Saved for Later: it waits, but out of For review.
  entry("question:later", "conv_later", {
    later: { at: ago(8), version: 1 } as TaskListEntry["later"],
  }),
];

/** Dismissed from review, for the person, and still dismissed. */
const dismissed = new Set<string>();
const writes: string[] = [];

const bots = [{ id: OPS, name: "Operations", avatarSeed: "operations" }];
const attention = { bots: [attentionOf(OPS, "Operations")] };
const originalFetch = globalThis.fetch;
let originalOrganization: string | undefined;

function taskListPage() {
  const entries = waiting.filter((one) => !dismissed.has(one.id));
  return {
    entries,
    counts: {
      needsYou: entries.length,
      beingHandled: 0,
      done: 0,
      now: 0,
      later: entries.filter((one) => one.later).length,
    },
    nextCursor: null,
    unavailable: [],
    day: {
      date: "2026-12-31",
      timeZone: "UTC",
      startsAt: "2026-12-31T00:00:00.000Z",
      endsAt: "2027-01-01T00:00:00.000Z",
    },
  };
}

function sizeTheList(): () => void {
  const proto = HTMLElement.prototype;
  const saved = Object.getOwnPropertyDescriptor(proto, "offsetHeight");
  Object.defineProperty(proto, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.id === "topicList") return 900;
      return saved?.get?.call(this) ?? 0;
    },
  });
  return () => {
    if (saved) Object.defineProperty(proto, "offsetHeight", saved);
    else Reflect.deleteProperty(proto, "offsetHeight");
  };
}
let unsize = () => {};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:53114/" });
  unsize = sizeTheList();
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(HERE);
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1:53114");
      const path = decodeURIComponent(url.pathname);
      const method = (init?.method ?? "GET").toUpperCase();
      if (path.endsWith("/deployment"))
        return Response.json({
          edition: "team",
          generativeUi: true,
          selfHostBanner: false,
          localEvaluation: false,
          redesign: true,
          personalOrder: true,
          inbox: true,
        });
      if (path === ME_PATH)
        return meResponse({
          user: { id: "dana", role: "user", email: "dana@example.test" },
        });
      const botList = answerBotsList(input, init, { visible: bots });
      if (botList) return botList;
      const counts = answerBotAttention(input, init, attention);
      if (counts) return counts;
      if (path === `${ORGANIZATION_PATH}/tasks`)
        return Response.json({ tasks: [], nextCursor: null });
      if (method === "GET" && path === `${ORGANIZATION_PATH}/conversations`) {
        const driver = url.searchParams.get("driver");
        return Response.json({
          conversations: conversations.filter(
            (one) => !driver || one.driver === driver,
          ),
          nextCursor: null,
        });
      }
      if (method === "GET" && path === TASK_LIST)
        return Response.json(taskListPage());
      if (method === "GET" && path === `${TASK_LIST}/history`)
        return Response.json({
          entries:
            url.searchParams.get("view") === "dismissed"
              ? waiting
                  .filter((one) => dismissed.has(one.id))
                  .map((one) => ({
                    ...one,
                    state: "dismissed",
                    dismissedAt: ago(0),
                    day: "2026-12-31",
                  }))
              : [],
          nextCursor: null,
        });
      const change = path.match(/\/task-list\/([^/]+)\/(dismiss|restore)$/);
      if (change && method === "POST") {
        const [, id, verb] = change as unknown as [string, string, string];
        const one = waiting.find((each) => each.id === id);
        if (!one) return problem(404, "No such entry.", "NOT_FOUND");
        writes.push(`${verb} ${id}`);
        if (verb === "dismiss") dismissed.add(id);
        else dismissed.delete(id);
        return Response.json({
          ...one,
          state: verb === "dismiss" ? "dismissed" : "needs_you",
        });
      }
      return problem(404, "Not served here.", "NOT_FOUND");
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterAll(async () => {
  cleanup();
  queryClient.clear();
  await settleReactWork();
  globalThis.fetch = originalFetch;
  setCurrentOrganization(originalOrganization);
  unsize();
  await GlobalRegistrator.unregister();
});

function view() {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [`/bot?agent=${OPS}`] }),
    routeTree: createRootRoute({
      component: () => (
        <ShellProvider>
          <SidePanelProvider>
            <SubthreadList />
          </SidePanelProvider>
        </ShellProvider>
      ),
    }),
  });
  const { container } = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return container;
}

/** The subthreads For review lists, top to bottom, and the mark each draws. */
const forReview = (root: HTMLElement) =>
  Array.from(
    root.querySelectorAll<HTMLElement>(
      '[data-group="review"] button[data-topic]',
    ),
  ).map((button) => `${button.dataset.ref} ${button.dataset.stateKey}`);

const rowButton = (root: HTMLElement, id: string) =>
  root.querySelector<HTMLButtonElement>(`button[data-topic][data-ref="${id}"]`);

const theRest = (root: HTMLElement) =>
  Array.from(
    root.querySelectorAll<HTMLElement>(
      '[data-group="rest"] button[data-topic]',
    ),
  ).map((button) => button.dataset.ref);

test("For review fills from what waits on the person, approval first, then a reply, an error and a paused run; a find and Later stay out", async () => {
  const root = view();
  await waitFor(
    () =>
      expect(forReview(root)).toEqual([
        "conv_share approval",
        "conv_signup input",
        "conv_failed error",
        "conv_paused paused",
      ]),
    { timeout: 4000 },
  );
  // What it asks is said with the row, as the old design's waiting line said it.
  expect(rowButton(root, "conv_signup")?.getAttribute("aria-label")).toContain(
    "Which plan should the signup page lead with?",
  );
  expect(theRest(root)).toEqual(
    expect.arrayContaining(["conv_finding", "conv_later", "conv_calm"]),
  );
  // Saved for Later still draws its mark, out of For review.
  expect(rowButton(root, "conv_later")?.dataset.stateKey).toBe("input");
  expect(rowButton(root, "conv_finding")?.dataset.stateKey).toBeUndefined();
  cleanup();
});

test("Dismiss from review takes a row out for the person, Undo puts it back, Restore to review does too, and a new ask brings it back", async () => {
  const root = view();
  await waitFor(() => expect(forReview(root)).toContain("conv_signup input"), {
    timeout: 4000,
  });

  // The cross at the row's end: out of For review at once, and sent as Inbox's own dismiss.
  const cross = within(root).getByRole("button", {
    name: /^Dismiss conv_signup from review$/,
  });
  act(() => cross.click());
  await waitFor(() =>
    expect(forReview(root)).not.toContain("conv_signup input"),
  );
  expect(theRest(root)).toContain("conv_signup");
  await waitFor(() => expect(writes).toContain("dismiss question:signup"));

  // Undo, on the bar: back in For review, brought back on the server.
  const undo = await within(document.body).findByRole("button", {
    name: "Undo",
  });
  act(() => undo.click());
  await waitFor(() => expect(writes).toContain("restore question:signup"));
  await waitFor(() => expect(forReview(root)).toContain("conv_signup input"));

  // Dismissed again and left: the row's menu offers Restore to review, which brings it back.
  act(() =>
    within(root)
      .getByRole("button", { name: /^Dismiss conv_signup from review$/ })
      .click(),
  );
  await waitFor(() =>
    expect(forReview(root)).not.toContain("conv_signup input"),
  );
  await waitFor(() =>
    expect(
      writes.filter((one) => one === "dismiss question:signup"),
    ).toHaveLength(2),
  );
  const row = rowButton(root, "conv_signup") as HTMLButtonElement;
  act(() => {
    fireEvent.contextMenu(row);
  });
  const restore = await waitFor(() => {
    const item = document.querySelector<HTMLElement>('[data-action="restore"]');
    expect(item).toBeTruthy();
    return item as HTMLElement;
  });
  act(() => restore.click());
  await waitFor(() =>
    expect(
      writes.filter((one) => one === "restore question:signup"),
    ).toHaveLength(2),
  );
  await waitFor(() => expect(forReview(root)).toContain("conv_signup input"));

  // Dismissed once more, then the Bot asks something new there: once the server says what waits
  // changed (its hint on the events socket), the row is back in For review by itself.
  act(() =>
    within(root)
      .getByRole("button", { name: /^Dismiss conv_signup from review$/ })
      .click(),
  );
  await waitFor(() =>
    expect(forReview(root)).not.toContain("conv_signup input"),
  );
  await waitFor(() =>
    expect(
      writes.filter((one) => one === "dismiss question:signup"),
    ).toHaveLength(3),
  );
  waiting.push(
    entry("approval:signup_copy", "conv_signup", {
      ask: "approval",
      title: "Publish the new signup copy",
    }),
  );
  act(() => applyHint(queryClient, { changed: ["needsYou"] }));
  await waitFor(() =>
    expect(forReview(root)).toContain("conv_signup approval"),
  );
});
