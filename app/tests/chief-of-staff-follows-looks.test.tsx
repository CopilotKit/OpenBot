import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  QueryClient,
  QueryClientProvider,
  type QueryKey,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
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
import { forgetFirstLooks } from "@/components/chief-of-staff/sees-more";
import { forgetFollowedLooks } from "@/components/proactivity/look-answer";
import { Toaster } from "@/components/ui/toast";
import type { ProactivityLook } from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import {
  botEventWakeUpsQueryOptions,
  botLooksQueryOptions,
  eventWakeUpSourcesQueryOptions,
} from "@/lib/bot-proactivity/queries";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import {
  chiefOfStaffActivityQueryOptions,
  chiefOfStaffQueryOptions,
  proactivityUsageQueryOptions,
} from "@/lib/chief-of-staff/queries";
import { applyHint } from "@/lib/live/apply-hints";
import {
  HINT_KINDS,
  type HintKind,
  hinted,
  noteKindsSent,
} from "@/lib/live/hinted";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { proactivityPauseQueryOptions } from "@/lib/proactive";
import { queryClient } from "@/query-client";
import { Route as ActivityRoute } from "@/routes/_authed/_app/chief-of-staff.settings.activity";
import { Route as SettingsRoute } from "@/routes/_authed/_app/chief-of-staff.settings.index";
import { Route as TasksRoute } from "@/routes/_authed/_app/chief-of-staff.tasks";
import { PREFERENCES_PATH, preferencesResponse } from "./accounts-api";
import { answerBotAttention, answerBotsList } from "./bots-api";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  TASKS_PATH,
} from "./conversations-api";
import {
  answerScheduleLists,
  ORGANIZATION_PATH,
  pathOf,
} from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * FOUND 2026-12-11: after the Chief of Staff's first look had ended, its page still read "Not looked
 * yet" until a reload. The page reads its state again when the server says a Bot's work moved
 * (`dataChanged`, kind `activity`); the server said nothing when a look started or ended, and the
 * app read only the reads `readsFor` listed, so the Activity log, the looks used and a Bot's recent
 * looks were never read again on a hint either.
 *
 * Driven through the real socket hook and the Chief of Staff's own routes against a fake of OpenBot's
 * API in the shapes the spec promises: a look runs and ends on the server, the server says so on the
 * socket as it now does, and what is on screen moves with no reload.
 */

const usageWindow = {
  from: "2026-12-11T00:00:00.000Z",
  to: "2026-12-11T23:59:59.000Z",
  looks: 1,
  checkedNotWoken: 0,
  byBot: [],
  byWake: [],
};
const ORG = "default";
const BASE = `${ORGANIZATION_PATH}/people/me/chief-of-staff`;
const PERSON = `${ORGANIZATION_PATH}/people/me`;
const startedAt = new Date().toISOString();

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

type LastRun = {
  startedAt: string;
  outcome: string;
  itemsRaised: number;
  why: string | null;
  trigger?: string;
  skipReason?: string | null;
  finishedAt?: string | null;
} | null;

/** What the server holds: the Chief of Staff, its last look, its Activity log, and Run now's answer. */
const server = {
  lastRun: null as LastRun,
  hasLooked: false,
  looks: [] as ProactivityLook[],
  run: { queued: true } as Record<string, unknown>,
  ran: 0,
};

const look = (state: "running" | "quiet"): ProactivityLook =>
  ({
    id: "run_first",
    kind: "look",
    bot: { id: "cos", name: "Chief of Staff", avatarSeed: "cos-seed" },
    chiefOfStaff: true,
    checkInId: "chk_cos",
    startedAt,
    finishedAt: state === "running" ? null : startedAt,
    wake: { source: "schedule", event: null, fromBots: [], inFlight: null },
    round: null,
    reads: { total: 0, apps: [] },
    outcome: { state, raised: 0, heldBack: 0, skipReason: null, why: null },
    looks: 1,
    runNow: true,
    heldBack: [],
  }) as unknown as ProactivityLook;

const state = () => ({
  chiefOfStaff: {
    botId: "cos",
    name: "Chief of Staff",
    conversationId: "conv_cos",
    checkInId: "chk_cos",
    createdAt: startedAt,
    lastRun: server.lastRun,
    nextSweepAt: "2099-12-08T15:00:00Z",
    intervalMinutes: 240,
    covered: 4,
    hasLooked: server.hasLooked,
  },
  off: null,
});

const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;
let originalWebSocket: typeof WebSocket;
let originalOrganization: string | undefined;
type Globals = { WebSocket: typeof WebSocket };
const globals = globalThis as unknown as Globals;

const serve = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = pathOf(input);
  if (path === `${ORGANIZATION_PATH}/deployment`)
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
      // Every kind, so nothing on the page polls: only a hint can move it.
      dataChanged: [...HINT_KINDS],
    });
  const bots = answerBotsList(input, init, { visible: [] });
  if (bots) return bots;
  const attention = answerBotAttention(input, init, { bots: [] });
  if (attention) return attention;
  const schedules = answerScheduleLists(input, init, {});
  if (schedules) return schedules;
  if (path === BASE) return NativeResponse.json(state());
  // Look now: queued, as the server answers when no look is under way or ran minutes ago.
  if (
    path === `${ORGANIZATION_PATH}/check-ins/chk_cos/run` &&
    init?.method === "POST"
  ) {
    server.ran += 1;
    return NativeResponse.json(server.run);
  }
  // The first look, started as the page opens: the server answers with it under way.
  if (path === `${BASE}/set-up`) {
    server.hasLooked = true;
    server.lastRun = {
      startedAt,
      outcome: "running",
      itemsRaised: 0,
      why: null,
    };
    server.looks = [look("running")];
    return NativeResponse.json(state());
  }
  if (path === `${PERSON}/task-list`)
    return NativeResponse.json({
      entries: [],
      counts: { now: 0, today: 0, handled: 0, done: 0, total: 0 },
      nextCursor: null,
    });
  if (path === `${PERSON}/proactivity/activity`)
    return NativeResponse.json({ looks: server.looks, nextCursor: null });
  if (path === `${PERSON}/proactivity/usage`)
    return NativeResponse.json({
      looksPerDay: 24,
      timeZone: "UTC",
      // The whole answer the spec promises: the Settings page reads today's and the week's looks.
      today: usageWindow,
      week: usageWindow,
    });
  if (path === `${BASE}/closed-items`)
    return NativeResponse.json({ items: [], nextCursor: null });
  if (path === PREFERENCES_PATH)
    return preferencesResponse({
      preferences: {
        messageListEmphasis: "thread",
        selfHostBannerDismissed: true,
        narration: null,
        skin: "openbot",
        proactive: "on",
      },
    });
  if (path === TASKS_PATH)
    return NativeResponse.json({ tasks: [], nextCursor: null });
  if (path === CONVERSATIONS_PATH)
    return NativeResponse.json(conversationPage([]));
  return NativeResponse.json({}, { status: 404 });
}) as unknown as typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010" });
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = ServerSocket;
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(ORG);
});
beforeEach(() => {
  // A first look another file's test started is not this page load's.
  forgetFirstLooks();
  globalThis.fetch = serve;
  server.lastRun = null;
  server.hasLooked = false;
  server.looks = [];
  server.run = { queued: true };
  server.ran = 0;
  ServerSocket.opened = [];
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "alice",
    email: "alice@example.com",
    name: "Alice",
    role: "user",
  });
});
afterEach(() => {
  cleanup();
  forgetFollowedLooks();
  queryClient.clear();
  noteKindsSent([]);
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  globals.WebSocket = originalWebSocket;
  setCurrentOrganization(originalOrganization);
  GlobalRegistrator.unregister();
});

/** The page, with the app's socket open beside it as every page has it. */
function Shell() {
  useChannelEvents();
  return <Outlet />;
}

async function drawn(at: string) {
  const root = createRootRoute({ component: Shell });
  const route = (path: string, component: unknown) =>
    createRoute({
      getParentRoute: () => root,
      path,
      component: component as never,
    });
  const router = createRouter({
    routeTree: root.addChildren([
      route("/chief-of-staff", () => <p>Chat tab</p>),
      route("/chief-of-staff/tasks", TasksRoute.options.component),
      route("/chief-of-staff/settings", SettingsRoute.options.component),
      route(
        "/chief-of-staff/settings/activity",
        ActivityRoute.options.component,
      ),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
      <Toaster />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(ServerSocket.opened).toHaveLength(1));
  const socket = ServerSocket.opened[0] as ServerSocket;
  act(() => socket.onopen?.(new Event("open")));
  return { view, socket, router };
}

/** The look ends on the server, which says so on the socket: what it now sends for every look. */
function lookEnds(socket: ServerSocket) {
  server.lastRun = { startedAt, outcome: "quiet", itemsRaised: 0, why: null };
  server.looks = [look("quiet")];
  act(() =>
    socket.say({ changed: ["activity"], organizationId: ORG, botId: "cos" }),
  );
}

const statusOf = (view: ReturnType<typeof render>) =>
  view.container.querySelector("[data-slot=chief-of-staff-status]");

/*
 * The status line is under its Settings' sentence now: its page is its conversation, whose header has
 * Look now and no status line. A look running when Settings opens, then ending on the server.
 */
test("a look ending moves the status line on its Settings, with no reload", async () => {
  server.hasLooked = true;
  server.lastRun = { startedAt, outcome: "running", itemsRaised: 0, why: null };
  server.looks = [look("running")];
  const { view, socket } = await drawn("/chief-of-staff/settings");
  await waitFor(() =>
    expect(statusOf(view)?.getAttribute("data-last-look")).toBe("running"),
  );
  lookEnds(socket);
  await waitFor(() =>
    expect(statusOf(view)?.getAttribute("data-last-look")).toBe("quiet"),
  );
  expect(statusOf(view)?.getAttribute("data-last-look-at")).toBe(startedAt);
});

test("the Activity log moves with the look too, with no reload", async () => {
  server.hasLooked = true;
  server.lastRun = { startedAt, outcome: "running", itemsRaised: 0, why: null };
  server.looks = [look("running")];
  const { view, socket } = await drawn("/chief-of-staff/settings/activity");
  const outcomes = () =>
    [
      ...view.container.querySelectorAll<HTMLElement>("[data-row=look-row]"),
    ].map((row) => row.getAttribute("data-outcome"));
  await waitFor(() => expect(outcomes()).toEqual(["running"]));
  await act(settleReactWork);
  lookEnds(socket);
  await waitFor(() => expect(outcomes()).toEqual(["quiet"]));
});

/*
 * FOUND IN DOGFOODING (18 Dec 2026): "Look now: I click that button and it just goes grey, but never
 * does anything." The server queued the look and answered `queued`; the app said nothing for a queued
 * look, so the button greyed for the request, came back as it was, and the look ran unseen. Now the
 * press reads as working until the look it queued ends, and what that look found is said, wherever
 * the person went meanwhile.
 */
const earlier = new Date(Date.now() - 3 * 3_600_000).toISOString();

/** The header's Look now on All tasks, once the page knows its Chief of Staff. */
async function lookNow(view: ReturnType<typeof render>) {
  return waitFor(() => {
    const button = view.container.querySelector<HTMLButtonElement>(
      "[data-look-now]",
    );
    if (!button || button.disabled) throw new Error("not ready yet");
    return button;
  });
}

/** The server runs the look Look now queued and ends it as `ended`, saying so on the socket each time. */
function lookRunsThenEnds(socket: ServerSocket, ended: Partial<LastRun>) {
  const now = new Date().toISOString();
  server.lastRun = {
    startedAt: now,
    outcome: "running",
    trigger: "run_now",
    itemsRaised: 0,
    why: null,
    finishedAt: null,
  };
  act(() =>
    socket.say({ changed: ["activity"], organizationId: ORG, botId: "cos" }),
  );
  return () => {
    server.lastRun = {
      ...(server.lastRun as NonNullable<LastRun>),
      finishedAt: now,
      ...ended,
    };
    act(() =>
      socket.say({
        changed: ["activity", "needsYou"],
        organizationId: ORG,
        botId: "cos",
      }),
    );
  };
}

const toasts = () => [...document.querySelectorAll("[data-slot=toast]")];

test("Look now that queues a look reads as working until it ends, then says what it found, wherever you went", async () => {
  server.hasLooked = true;
  server.lastRun = {
    startedAt: earlier,
    outcome: "quiet",
    trigger: "schedule",
    itemsRaised: 0,
    why: null,
    finishedAt: earlier,
  };
  const { view, socket, router } = await drawn("/chief-of-staff/tasks");
  const look = await lookNow(view);
  expect(look.getAttribute("aria-busy")).toBe("false");
  fireEvent.click(look);
  await waitFor(() => expect(server.ran).toBe(1));
  // Queued: the request is done and the page has read its state again, and it still reads as working.
  await act(settleReactWork);
  expect(look.getAttribute("aria-busy")).toBe("true");
  expect(toasts()).toHaveLength(0);

  const ends = lookRunsThenEnds(socket, { outcome: "raised", itemsRaised: 2 });
  await act(settleReactWork);
  expect(look.getAttribute("aria-busy")).toBe("true");
  // The person goes elsewhere while it looks: the answer still comes.
  await act(() => router.navigate({ to: "/chief-of-staff/settings" }));
  ends();
  const said = await waitFor(() => {
    const [one] = toasts();
    if (!one) throw new Error("nothing said yet");
    return one as HTMLElement;
  });
  // Open goes where what it found is: All tasks.
  fireEvent.click(within(said).getByRole("button", { name: "Open" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/chief-of-staff/tasks"),
  );
  // Ended: Look now can be pressed for a new look again.
  const again = await lookNow(view);
  await waitFor(() => expect(again.getAttribute("aria-busy")).toBe("false"));
  expect(server.ran).toBe(1);
});

test("a look Look now queued that couldn't look says why, never nothing", async () => {
  server.hasLooked = true;
  server.lastRun = {
    startedAt: earlier,
    outcome: "quiet",
    trigger: "schedule",
    itemsRaised: 0,
    why: null,
    finishedAt: earlier,
  };
  const why = "Gmail didn't answer.";
  const { view, socket } = await drawn("/chief-of-staff/tasks");
  fireEvent.click(await lookNow(view));
  await waitFor(() => expect(server.ran).toBe(1));
  lookRunsThenEnds(socket, { outcome: "failed", why })();
  const said = await waitFor(() => {
    const [one] = toasts();
    if (!one) throw new Error("nothing said yet");
    return one as HTMLElement;
  });
  // The server's sentence is what is under test here: why it couldn't look.
  expect(said.textContent).toContain(why);
  await waitFor(() =>
    expect(
      view.container
        .querySelector("[data-look-now]")
        ?.getAttribute("aria-busy"),
    ).toBe("false"),
  );
});

/** Whether a hint of `kind` about Bot `b1` marks this read stale, as it sits in the cache. */
function staleAfter(
  options: { queryKey: QueryKey; meta?: Record<string, unknown> },
  kind: HintKind,
) {
  const client = new QueryClient();
  const query = client.getQueryCache().build(client, options as never);
  query.setData({});
  applyHint(client, { changed: [kind], botId: "b1" });
  return query.state.isInvalidated;
}

test("every read that says a kind feeds it is read again on a hint of that kind", () => {
  // The reads a look moves, each read again on what moves it.
  const fed: [{ queryKey: QueryKey }, HintKind][] = [
    [chiefOfStaffQueryOptions(), "activity"],
    [chiefOfStaffActivityQueryOptions(), "activity"],
    [chiefOfStaffActivityQueryOptions(), "needsYou"],
    [proactivityUsageQueryOptions(), "activity"],
    [botLooksQueryOptions("b1"), "activity"],
    [botLooksQueryOptions("b1"), "needsYou"],
    [proactivityPauseQueryOptions("b1"), "activity"],
    [botEventWakeUpsQueryOptions(["chk_1"]), "routines"],
    [eventWakeUpSourcesQueryOptions(), "grants"],
  ];
  for (const [options, kind] of fed)
    expect([options.queryKey, kind, staleAfter(options, kind)]).toEqual([
      options.queryKey,
      kind,
      true,
    ]);
  // One Bot's read is not another Bot's.
  expect(staleAfter(botLooksQueryOptions("b2"), "activity")).toBe(false);
  // Any read that says so, however new, under a key nobody listed.
  expect(
    staleAfter({ queryKey: ["new-screen"], ...hinted("memory") }, "memory"),
  ).toBe(true);
  expect(
    staleAfter({ queryKey: ["new-screen"], ...hinted("memory") }, "bots"),
  ).toBe(false);
});
