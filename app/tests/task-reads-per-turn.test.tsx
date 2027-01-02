import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  environmentManager,
  QueryClient,
  QueryClientProvider,
  type TimeoutCallback,
  timeoutManager,
  useQuery,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { TaskSteer } from "@/components/tasks/task-steer";
import type { ChannelActivityEvent } from "@/lib/channels/use-channel-events";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { HINT_KINDS, noteKindsSent } from "@/lib/live/hinted";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import {
  delegatingConversationsQueryOptions,
  taskQueryOptions,
} from "@/lib/tasks/queries";
import { settleReactWork } from "./settle-react-work";

/*
 * THREE SHORT TURNS WITH THE GENERAL ASSISTANT READ EACH OF ITS TASKS ONCE, AND THE ONE THAT WORKS AT
 * ITS OWN TURN'S START AND END, HOWEVER MANY WORDS THE SOCKET SAYS MEANWHILE.
 *
 * FOUND ON STAGING (build 344, 1 Jan 2027): three short turns in the General Assistant's conversation
 * read its tasks (GET tasks/:id) 42 times from one tab. Each turn's start and end read every task the
 * conversation had handed out, finished ones too; a task's report read them all twice; each hint
 * that what waits on the person changed read them again; and a working task was read every three
 * seconds by each part that drew it.
 *
 * Driven through the real socket hook and the real task reads, with the socket and the API stood in:
 * the conversation has three tasks it handed out earlier, drawn as the chat draws one (its row, and
 * the line under it saying what the person told it); the first two turns are plain answers, and the
 * third hands out a fourth task, which works for a few seconds and reports back.
 */

const ORG = "default";
const BASE = `/api/v2/organizations/${ORG}`;
const MAIN = "channel_general";
const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;
/** How long the stand-in takes to answer a read: long enough for events to land while one is out. */
const ANSWER_MS = 30;

/** The browser's socket, held so the test can speak as the server. */
class ServerSocket extends EventTarget implements WebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static opened: ServerSocket[] = [];
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  binaryType: BinaryType = "blob";
  bufferedAmount = 0;
  extensions = "";
  protocol = "";
  readyState: WebSocket["readyState"] = 1;
  onclose: WebSocket["onclose"] = null;
  onerror: WebSocket["onerror"] = null;
  onmessage: WebSocket["onmessage"] = null;
  onopen: WebSocket["onopen"] = null;
  readonly url: string;
  constructor(url: string | URL) {
    super();
    this.url = String(url);
    ServerSocket.opened.push(this);
  }
  close() {}
  send() {}
  /** One frame from the server. */
  say(frame: unknown) {
    this.onmessage?.(
      new MessageEvent("message", { data: JSON.stringify(frame) }),
    );
  }
}

/** The task reads' timers, run by the test as the seconds pass (`secondsPass`). */
const intervals = new Map<
  number,
  { callback: TimeoutCallback; delay: number }
>();
let nextInterval = 1;

type WireTask = Record<string, unknown> & { id: string; status: string };

/** A task as the API answers it, handed out in the General Assistant's conversation. */
function wireTask(id: string, status: string): WireTask {
  return {
    id,
    botId: "bot_general",
    conversationId: `${id}_thread`,
    threadId: `${id}_t`,
    title: `Task ${id}`,
    why: null,
    origin: "delegated",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    originConversationId: MAIN,
    status,
    failure: null,
    failedAt: null,
    next: null,
    resolvedAt: null,
    lastActivityAt: "2027-01-01T09:00:00.000Z",
    createdAt: "2027-01-01T09:00:00.000Z",
    updatedAt: "2027-01-01T09:00:00.000Z",
  };
}

/** What the server holds. */
const server = { tasks: new Map<string, WireTask>() };

/** Every GET tasks/:id, by task. */
let taskReads = new Map<string, number>();
/** Every GET tasks, the task list. */
let listReads = 0;
const readsOf = (id: string) => taskReads.get(id) ?? 0;
const allReads = () => [...taskReads.values()].reduce((sum, n) => sum + n, 0);

function answer(path: string): Response {
  if (path === `${BASE}/deployment`)
    return NativeResponse.json({
      edition: "team",
      localEvaluation: false,
      generativeUi: true,
      selfHostBanner: false,
      transcription: false,
      voice: false,
      durableHistory: true,
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      builtInBots: true,
      isolatedBots: false,
      botComputers: true,
      dataChanged: [...HINT_KINDS],
    });
  if (path === `${BASE}/tasks`)
    return NativeResponse.json({
      tasks: [...server.tasks.values()],
      nextCursor: null,
    });
  const one = path.match(/\/tasks\/([^/]+)$/);
  if (one?.[1]) {
    const task = server.tasks.get(one[1]);
    return task
      ? NativeResponse.json({ task })
      : NativeResponse.json({ code: "NOT_FOUND" }, { status: 404 });
  }
  return NativeResponse.json({ error: "not served" }, { status: 404 });
}

const serve = ((input: RequestInfo | URL) => {
  const path = new URL(String(input), "http://127.0.0.1:3010").pathname;
  const one = path.match(/\/tasks\/([^/]+)$/);
  if (one?.[1]) taskReads.set(one[1], readsOf(one[1]) + 1);
  if (path === `${BASE}/tasks`) listReads += 1;
  return new Promise<Response>((resolve) =>
    setTimeout(() => resolve(answer(path)), ANSWER_MS),
  );
}) as unknown as typeof fetch;

type Globals = { WebSocket: typeof WebSocket };
const globals = globalThis as unknown as Globals;
let originalWebSocket: typeof WebSocket;
let originalOrganization: string | undefined;
let wasServer = true;
let originalSetTimeout: typeof window.setTimeout;
/** The socket's read after it opens (`readAgain`), held and run by the test, never in real time. */
const readAgain: (() => void)[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010" });
  originalSetTimeout = window.setTimeout;
  window.setTimeout = ((
    handler: TimerHandler,
    ms?: number,
    ...rest: unknown[]
  ) => {
    if (typeof handler === "function" && handler.name === "readAgain") {
      readAgain.push(handler as () => void);
      return 0;
    }
    return originalSetTimeout(handler, ms, ...rest);
  }) as typeof window.setTimeout;
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = ServerSocket;
  globalThis.fetch = serve;
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(ORG);
  wasServer = environmentManager.isServer();
  environmentManager.setIsServer(() => false);
  timeoutManager.setTimeoutProvider({
    setTimeout: (callback, delay) =>
      setTimeout(callback, delay) as unknown as number,
    clearTimeout: (id) => clearTimeout(id as number),
    setInterval: (callback, delay) => {
      const id = nextInterval++;
      intervals.set(id, { callback, delay });
      return id;
    },
    clearInterval: (id) => {
      intervals.delete(id as number);
    },
  });
});
afterEach(() => {
  cleanup();
  noteKindsSent([]);
});
afterAll(async () => {
  await settleReactWork();
  timeoutManager.setTimeoutProvider({
    setTimeout: (callback, delay) =>
      setTimeout(callback, delay) as unknown as number,
    clearTimeout: (id) => clearTimeout(id as number),
    setInterval: (callback, delay) =>
      setInterval(callback, delay) as unknown as number,
    clearInterval: (id) => clearInterval(id as number),
  });
  environmentManager.setIsServer(() => wasServer);
  window.setTimeout = originalSetTimeout;
  globalThis.fetch = originalFetch;
  globals.WebSocket = originalWebSocket;
  setCurrentOrganization(originalOrganization);
  GlobalRegistrator.unregister();
});

/** A task's row under the reply that handed it out, saying where it stands and when it last acted. */
function TaskRow({ id }: { id: string }) {
  const task = useQuery(taskQueryOptions(id)).data;
  if (!task) return null;
  return (
    <li
      aria-label={task.title}
      data-last={task.lastActivityAt}
      data-state={task.status}
    >
      {task.title}
    </li>
  );
}

/** The tasks the conversation shows, each drawn as the chat draws a hand-off: its row, and its steer line. */
let shown: string[] = [];
let shownChanged = () => {};
function Transcript() {
  const [ids, setIds] = useState(shown);
  shownChanged = () => setIds([...shown]);
  return (
    <ul>
      {ids.map((id) => (
        <div key={id}>
          <TaskRow id={id} />
          <TaskSteer taskId={id} />
        </div>
      ))}
    </ul>
  );
}

/** The sidebar, which reads the task list for the conversations whose work is under way. */
function Sidebar() {
  useQuery(delegatingConversationsQueryOptions());
  return null;
}

function Page() {
  useChannelEvents();
  return (
    <>
      <Sidebar />
      <Transcript />
    </>
  );
}

let stamp = 0;
/** When the server read a conversation's work, later each time. */
const workAt = () =>
  `2027-01-01T10:00:${String(stamp++ % 60).padStart(2, "0")}.000000Z`;
let minute = 0;
/** A moment of the turn, later each time. */
const at = () =>
  `2027-01-01T10:${String(10 + Math.floor(minute / 60)).padStart(2, "0")}:${String(minute++ % 60).padStart(2, "0")}.000Z`;

const said = (
  channelId: string,
  agentId: string | null,
  text: string,
): ChannelActivityEvent => ({
  channelId,
  lastMessage: text,
  lastMessageAt: at(),
  lastMessageAgentId: agentId,
});
/** A turn started or ended there; what it waits on rides with it, as the server sends it. */
const busy = (channelId: string, on: boolean): ChannelActivityEvent => ({
  channelId,
  lastMessage: null,
  lastMessageAt: null,
  lastMessageAgentId: null,
  busy: on,
  work: [],
  workAt: workAt(),
});
/** What the conversation waits on moved with no turn moving: a task it asked for reported back. */
const workMoved = (channelId: string): ChannelActivityEvent => ({
  channelId,
  lastMessage: null,
  lastMessageAt: null,
  lastMessageAgentId: null,
  work: [],
  workAt: workAt(),
});
/** What waits on the person changed: a task made, its turn queued or finished. */
const needsYou = { changed: ["needsYou", "activity"], organizationId: ORG };

/** Let the reads asked for land. */
async function landed() {
  await act(() => new Promise((resolve) => setTimeout(resolve, ANSWER_MS * 3)));
  await act(settleReactWork);
}

let socket: ServerSocket;
async function say(frame: unknown) {
  act(() => socket.say(frame));
  await landed();
}

/** Three seconds pass: every read that polls at that pace or faster is asked once more. */
async function secondsPass() {
  for (const { callback, delay } of [...intervals.values()])
    if (delay <= 3_000) act(() => callback());
  await landed();
}

/** A short turn in the General Assistant's conversation. */
async function shortTurn(question: string, reply: string) {
  await say(said(MAIN, null, question));
  await say(busy(MAIN, true));
  await secondsPass();
  await say(said(MAIN, "bot_general", reply));
  await say(busy(MAIN, false));
  await secondsPass();
}

test("three short turns with the General Assistant read each task once, and the one that works at its own turn's start and end", async () => {
  for (const id of ["t1", "t2", "t3"])
    server.tasks.set(id, wireTask(id, "ready_for_review"));
  shown = ["t1", "t2", "t3"];
  taskReads = new Map();
  ServerSocket.opened = [];
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createRouter({
    routeTree: createRootRoute({ component: Page }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(ServerSocket.opened).toHaveLength(1));
  socket = ServerSocket.opened[0] as ServerSocket;
  act(() => socket.onopen?.(new Event("open")));
  await waitFor(() => expect(view.getAllByRole("listitem")).toHaveLength(3));
  await landed();
  // The conversation opens: each task it handed out is read once, however many parts draw it.
  expect([readsOf("t1"), readsOf("t2"), readsOf("t3")]).toEqual([1, 1, 1]);
  /*
   * The socket's first opening reads again, once and after a random moment, whatever the socket keeps
   * current that was asked before it was live (lib/live/resync.ts): the cards were read as the page
   * drew, before the socket opened, so what changed between their answer and the opening was never
   * told. The sidebar reads the task list, so the list is read again and lays every card; no card is
   * read on its own for it.
   */
  expect(readAgain).toHaveLength(1);
  const listReadsBefore = listReads;
  for (const run of readAgain.splice(0)) act(() => run());
  await landed();
  expect(listReads).toBe(listReadsBefore + 1);
  expect([readsOf("t1"), readsOf("t2"), readsOf("t3")]).toEqual([1, 1, 1]);

  await shortTurn("What's 17 times 23?", "391.");
  await shortTurn("Which day is 4 July?", "A Sunday.");

  // The third turn hands a task out, which works in its own conversation and reports back.
  await say(said(MAIN, null, "Find me flights to Lisbon"));
  await say(busy(MAIN, true));
  server.tasks.set("t4", wireTask("t4", "working"));
  shown = [...shown, "t4"];
  act(() => shownChanged());
  await say(needsYou);
  const thread = "t4_thread";
  /** The task says a line in its own conversation: a step, which the server stamps on the task too. */
  const taskSays = async (text: string) => {
    const line = said(thread, "bot_general", text);
    const held = server.tasks.get("t4");
    if (held)
      server.tasks.set("t4", { ...held, lastActivityAt: line.lastMessageAt });
    await say(line);
    return line;
  };
  await say(busy(thread, true));
  await taskSays("Searching three airlines");
  await secondsPass();
  const step = await taskSays("Comparing fares");
  await secondsPass();
  await secondsPass();
  // Its steps show on its row as they are said, with no read for them.
  expect(
    view.getByRole("listitem", { name: "Task t4" }).getAttribute("data-last"),
  ).toBe(step.lastMessageAt);
  expect(
    view.getByRole("listitem", { name: "Task t4" }).getAttribute("data-state"),
  ).toBe("working");

  await taskSays("Three fares found");
  const done = server.tasks.get("t4");
  if (done) server.tasks.set("t4", { ...done, status: "ready_for_review" });
  await say(busy(thread, false));
  await say(needsYou);
  await say(workMoved(MAIN));
  await say(said(MAIN, "bot_general", "Here is what it found."));
  await say(busy(MAIN, false));
  await secondsPass();

  // It finished, and its row says so, live.
  await waitFor(() =>
    expect(
      view
        .getByRole("listitem", { name: "Task t4" })
        .getAttribute("data-state"),
    ).toBe("ready_for_review"),
  );

  // The three finished tasks were not read again: nothing of theirs moved.
  expect([readsOf("t1"), readsOf("t2"), readsOf("t3")]).toEqual([1, 1, 1]);
  // The new one: its first read, and once at each edge of its own turn.
  expect(readsOf("t4")).toBeLessThanOrEqual(3);
  expect(allReads()).toBeLessThanOrEqual(6);
  expect(readAgain).toEqual([]);
}, 30_000);
