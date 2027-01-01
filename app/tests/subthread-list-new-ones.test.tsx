import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import { SidePanelProvider } from "@/components/redesign-shell/side-panel/side-panel";
import { SubthreadList } from "@/components/redesign-shell/subthread-list/subthread-list";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { applyToLists } from "@/lib/channels/use-channel-events";
import { applyHint } from "@/lib/live/apply-hints";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { rememberOnDevice } from "@/lib/sidebar-layout/device";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerBotAttention, answerBotsList, attentionOf } from "./bots-api";
import { ORGANIZATION_PATH, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A NEW SUBTHREAD IS IN THE SUBTHREADS LIST AS SOON AS ITS BOT SAYS SOMETHING, AND AN ASK THERE READS
 * AS WAITING ON THE PERSON. Through the list's own components, the live events the socket applies
 * (`applyToLists`) and its hint that what waits changed (`applyHint`), on a stand-in server that
 * answers listConversations as the server does: a subthread (one the person started from the main
 * chat, or a task its Bot handed out) is on a Bot's list only with withSubthreads.
 *
 * FOUND ON STAGING (1.5, candidate 237): a task the Bot started and a subthread where it asked never
 * appeared in the list, even after a reload: the list read the Bot's conversations without its
 * subthreads, and the live event for a conversation the roster doesn't hold read no list again.
 */
const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
const TASK_LIST = `${ORGANIZATION_PATH}/people/me/task-list`;
const OPS = "bot_ops";
const MAIN = "conv_main";
const now = Date.parse("2026-12-31T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

type Row = ReturnType<typeof conversation>;

function conversation(
  id: string,
  minutes: number,
  given: { driver?: "person" | "bot"; origin?: string; task?: boolean } = {},
) {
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
    driver: given.driver ?? "person",
    originConversationId: given.origin ?? null,
    main: id === MAIN,
    lastReadAt: ago(minutes),
    canRename: true,
    task: given.task ?? false,
    work: [],
  };
}

/** What the server holds: the main chat, and subthreads as they are made. */
const held: Row[] = [conversation(MAIN, 30)];
const isSubthread = (row: Row) => row.originConversationId !== null;
const waiting: TaskListEntry[] = [];
const asked: string[] = [];

function entry(id: string, conversationId: string): TaskListEntry {
  const at = ago(0);
  return {
    id,
    kind: "question",
    sourceId: id,
    state: "needs_you",
    speed: "today",
    rank: 1,
    title: "Which city should I use for the forecast?",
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
  } as TaskListEntry;
}

const bots = [{ id: OPS, name: "Operations", avatarSeed: "operations" }];
const attention = { bots: [attentionOf(OPS, "Operations")] };
const originalFetch = globalThis.fetch;
let originalOrganization: string | undefined;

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
  GlobalRegistrator.register({ url: "http://127.0.0.1:53115/" });
  unsize = sizeTheList();
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(HERE);
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1:53115");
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
          mainConversations: true,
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
        asked.push(url.search);
        const driver = url.searchParams.get("driver");
        const withSubthreads =
          url.searchParams.get("withSubthreads") === "true";
        return Response.json({
          conversations: held
            .filter((one) => withSubthreads || !isSubthread(one))
            .filter((one) => !driver || one.driver === driver)
            .toSorted((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt)),
          nextCursor: null,
        });
      }
      if (method === "GET" && path === TASK_LIST)
        return Response.json({
          entries: waiting,
          counts: {
            needsYou: waiting.length,
            beingHandled: 0,
            done: 0,
            now: 0,
            later: 0,
          },
          nextCursor: null,
          unavailable: [],
          day: {
            date: "2026-12-31",
            timeZone: "UTC",
            startsAt: "2026-12-31T00:00:00.000Z",
            endsAt: "2027-01-01T00:00:00.000Z",
          },
        });
      if (method === "GET" && path === `${TASK_LIST}/history`)
        return Response.json({ entries: [], nextCursor: null });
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

const rows = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>("button[data-topic]")).map(
    (button) => button.dataset.ref,
  );

const forReview = (root: HTMLElement) =>
  Array.from(
    root.querySelectorAll<HTMLElement>(
      '[data-group="review"] button[data-topic]',
    ),
  ).map((button) => `${button.dataset.ref} ${button.dataset.stateKey}`);

/** A line the Bot said in a conversation, as the conversation-events socket brings it. */
function botSaid(channelId: string, text: string) {
  const at = new Date().toISOString();
  const row = held.find((one) => one.id === channelId);
  if (row) Object.assign(row, { lastMessage: text, lastMessageAt: at });
  act(() =>
    applyToLists(queryClient, {
      channelId,
      lastMessage: text,
      lastMessageAt: at,
      lastMessageAgentId: OPS,
    }),
  );
}

test("a task the Bot starts and a subthread the person starts show in the list without a reload, and an ask moves the person's under For review, waiting", async () => {
  // Every subthread, the Bot's side too: the list's "All subthreads", as the person picked it.
  rememberOnDevice(HERE, `driver:${OPS}`, "all");
  const root = view();
  // The list asks for the Bot's subthreads with its conversations.
  await waitFor(
    () =>
      expect(
        asked.some((query) => query.includes("withSubthreads=true")),
      ).toBe(true),
    { timeout: 4000 },
  );
  /*
   * Never the main chat, though this stand-in sends it, as the server did before 1.5 (244): FOUND ON
   * STAGING, it listed as one more subthread, drawn open whenever the main chat was.
   */
  await act(() => settleReactWork());
  expect(rows(root)).not.toContain(MAIN);

  // The Bot hands out a task from the main chat: its thread is made, and the Bot speaks in it.
  held.push(
    conversation("conv_task", 0, { driver: "bot", origin: MAIN, task: true }),
  );
  botSaid("conv_task", "Checking tonight's doors time.");
  await waitFor(() => expect(rows(root)).toContain("conv_task"), {
    timeout: 4000,
  });

  // The person starts a subthread, and the Bot asks them something there.
  held.push(conversation("conv_mine", 0, { origin: MAIN }));
  botSaid("conv_mine", "Which city should I use for the forecast?");
  await waitFor(() => expect(rows(root)).toContain("conv_mine"), {
    timeout: 4000,
  });
  waiting.push(entry("question:city", "conv_mine"));
  act(() => applyHint(queryClient, { changed: ["needsYou"] }));
  // Under For review, marked as waiting on the person's answer: not as an error or a stop.
  await waitFor(() => expect(forReview(root)).toEqual(["conv_mine input"]), {
    timeout: 4000,
  });
});
