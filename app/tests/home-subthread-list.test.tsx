import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { MutationObserver, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import {
  ShellProvider,
  useHomeChosen,
  useShell,
} from "@/components/redesign-shell/shell-state";
import { SidePanelProvider } from "@/components/redesign-shell/side-panel/side-panel";
import { SubthreadList } from "@/components/redesign-shell/subthread-list/subthread-list";
import { applyToLists } from "@/lib/channels/use-channel-events";
import {
  handBackMutationOptions,
  takeOverMutationOptions,
} from "@/lib/main-chat/mutations";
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
 * HOME'S LIST OF SUBTHREADS, FROM THE SERVER'S OWN LIST (listConversations `subthreads`).
 *
 * Found 1 Jan 2027: Home built its list from the conversation list, which never holds a main chat's
 * subthreads or the work a Bot handed out, so "Bots are driving" was empty on a real server, and the
 * filter's counts waited for every page. Through the list's own components, on a stand-in server that
 * answers as the spec says: with `subthreads` the person's subthreads across every Bot, none archived,
 * narrowed by driver, and its first page counting each driver; without it, the conversation list,
 * which holds none of them.
 *
 * - Home lists every Bot's subthreads, handed-out work included, and never reads the conversation list
 *   for them.
 * - The filter says each choice's count from the first page, with more pages still to read.
 * - A take over heard on the socket moves the subthread to the person's choice, and the counts with it.
 */
const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
const OPS = "bot_ops";
const SUCCESS = "bot_success";
const now = Date.parse("2026-12-30T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

type Wire = {
  id: string;
  name: string;
  botIds: string[];
  threadId: string;
  active: boolean;
  lastMessageAt: string | null;
  summary: string | null;
  opening: string | null;
  lastMessage: string | null;
  lastMessageBotId: string | null;
  lastMessagePersonId: string | null;
  createdAt: string;
  pinned: boolean;
  pinRank: string | null;
  archivedAt: string | null;
  driver: "person" | "bot";
  lastReadAt: string | null;
  canRename: boolean;
  task: boolean;
  work: never[];
  main?: boolean;
  run?: number;
};

function row(
  id: string,
  botId: string,
  minutes: number,
  extra: Partial<Wire> = {},
): Wire {
  return {
    id,
    name: botId,
    botIds: [botId],
    threadId: `${id}_t`,
    active: true,
    lastMessageAt: ago(minutes),
    summary: id,
    opening: null,
    lastMessage: "Done.",
    lastMessageBotId: botId,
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
    ...extra,
  };
}

/** The person's main chats: on the conversation list, never on the list of subthreads. */
const mains = [
  row("ops_main", OPS, 0, { main: true }),
  row("success_main", SUCCESS, 0, { main: true }),
];
/**
 * Their subthreads across both Bots, more than one page: every seventh is work a Bot handed out and
 * drives, the rest they lead. One is archived, which the list leaves out.
 */
const subthreads: Wire[] = Array.from({ length: 56 }, (_, index) =>
  row(`sub_${index}`, index % 2 === 0 ? OPS : SUCCESS, index + 1, {
    driver: index % 7 === 0 ? "bot" : "person",
    task: index % 7 === 0,
    run: 0,
  }),
);
const archived = subthreads[55] as Wire;
archived.archivedAt = ago(1);

const bots = [
  { id: OPS, name: "Operations", avatarSeed: "operations" },
  { id: SUCCESS, name: "Success", avatarSeed: "success" },
];

const originalFetch = globalThis.fetch;
let originalOrganization: string | undefined;

/** Every read of listConversations, by its query. */
const reads: URLSearchParams[] = [];

/**
 * A server that sends the main chats on the list of subthreads too, as staging's did on 1.5 before
 * the list left them out (found on staging: the main chat drawn as one more subthread, highlighted).
 */
let sendsMains = false;

/** A shared conversation the person was brought into, led by a Bot that isn't theirs. */
const group = {
  ...row("grp_shared", "bot_someone_elses", 0),
  shared: true,
};
let sendsGroup = false;

function listed(url: URL): Response {
  const query = url.searchParams;
  reads.push(query);
  // Without `subthreads`, the conversation list: main chats only here, as on a real server.
  if (query.get("subthreads") !== "true")
    return Response.json({ conversations: mains, nextCursor: null });
  let rows = [
    ...(sendsMains ? mains : []),
    ...(sendsGroup ? [group] : []),
    ...subthreads.filter((one) => !one.archivedAt),
  ];
  const botId = query.get("botId");
  if (botId) rows = rows.filter((one) => one.botIds.includes(botId));
  const counted = {
    person: rows.filter((one) => one.driver === "person").length,
    bot: rows.filter((one) => one.driver === "bot").length,
    all: rows.length,
  };
  const driver = query.get("driver");
  if (driver) rows = rows.filter((one) => one.driver === driver);
  rows = [...rows].sort((one, other) =>
    (other.lastMessageAt ?? "").localeCompare(one.lastMessageAt ?? ""),
  );
  const from = Number(query.get("cursor") ?? 0);
  const limit = Number(query.get("limit") ?? 50);
  return Response.json({
    conversations: rows.slice(from, from + limit),
    nextCursor: from + limit < rows.length ? String(from + limit) : null,
    ...(from === 0 ? { driverCounts: counted } : {}),
  });
}

/**
 * Take over and hand back, as the server answers them (takeOverConversation, handBackConversation):
 * the run named must be the one it holds, and the answer says who drives it now, with the new run.
 */
function driverChange(id: string | undefined, how: string | undefined) {
  const held = subthreads.find((one) => one.id === id);
  if (!held) return problem(404, "Not found.", "NOT_FOUND");
  const driver = how === "take-over" ? "person" : "bot";
  held.driver = driver;
  held.run = (held.run ?? 0) + 1;
  return Response.json({
    conversationId: held.id,
    driver,
    tookOver: driver === "person",
    run: held.run,
  });
}

/**
 * happy-dom lays nothing out, so the list's virtual rows would draw none: its scroller gets the size
 * a desktop window gives it (the design's 310px column, 900px high).
 */
function sizeTheList(): () => void {
  const proto = HTMLElement.prototype;
  const saved = {
    offsetHeight: Object.getOwnPropertyDescriptor(proto, "offsetHeight"),
    offsetWidth: Object.getOwnPropertyDescriptor(proto, "offsetWidth"),
  };
  const sized = (name: "offsetHeight" | "offsetWidth", size: number) => {
    const own = saved[name];
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLElement) {
        if (this.id === "topicList") return size;
        return own?.get?.call(this) ?? 0;
      },
    });
  };
  sized("offsetHeight", 900);
  sized("offsetWidth", 310);
  return () => {
    for (const [name, own] of Object.entries(saved))
      if (own) Object.defineProperty(proto, name, own);
      else Reflect.deleteProperty(proto, name);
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
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.pathname.endsWith("/deployment"))
        return Response.json({
          edition: "team",
          generativeUi: true,
          selfHostBanner: false,
          localEvaluation: false,
          redesign: true,
          personalOrder: true,
          subthreadList: true,
        });
      if (url.pathname === ME_PATH)
        return meResponse({
          user: { id: "dana", role: "user", email: "dana@example.test" },
        });
      const botList = answerBotsList(input, init, { visible: bots });
      if (botList) return botList;
      const counts = answerBotAttention(input, init, {
        bots: [attentionOf(OPS, "Operations"), attentionOf(SUCCESS, "Success")],
      });
      if (counts) return counts;
      if (url.pathname === `${ORGANIZATION_PATH}/tasks`)
        return Response.json({ tasks: [], nextCursor: null });
      if (
        method === "GET" &&
        url.pathname === `${ORGANIZATION_PATH}/conversations`
      )
        return listed(url);
      const change = url.pathname.match(
        /\/conversations\/([^/]+)\/(take-over|hand-back)$/,
      );
      if (method === "POST" && change)
        return driverChange(change[1], change[2]);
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

/** Home's list, on a router made once the page exists. */
function home() {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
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
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** The rows of the Subthreads section, by the conversation each opens. */
const shownIds = (root: HTMLElement) =>
  Array.from(
    root.querySelectorAll<HTMLElement>('[data-group="rest"] a[data-topic]'),
  ).map((row) => row.dataset.ref);

const filterButton = (root: HTMLElement) =>
  root.querySelector<HTMLButtonElement>("button[data-driver-filter]");

/** The filter's choices as its menu draws them: label and count, or null where none is said. */
function choices(): Record<string, string | null> {
  const drawn: Record<string, string | null> = {};
  for (const item of document.querySelectorAll<HTMLElement>(
    '[role="menuitemradio"]',
  ))
    drawn[item.querySelector(".driver-label")?.textContent ?? ""] =
      item.querySelector(".driver-count")?.textContent ?? null;
  return drawn;
}

async function openFilter(root: HTMLElement) {
  const trigger = filterButton(root);
  if (!trigger) throw new Error("no filter");
  act(() => {
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
    fireEvent.mouseDown(trigger, { button: 0 });
    fireEvent.click(trigger);
  });
  await waitFor(() =>
    expect(document.querySelectorAll('[role="menuitemradio"]').length).toBe(3),
  );
}

async function choose(label: string) {
  const item = Array.from(
    document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
  ).find((one) => one.querySelector(".driver-label")?.textContent === label);
  if (!item) throw new Error(`no choice ${label}`);
  act(() => item.click());
  await waitFor(() =>
    expect(document.querySelectorAll('[role="menuitemradio"]').length).toBe(0),
  );
}

const bySubthreads = (query: URLSearchParams) =>
  query.get("subthreads") === "true";

test("Home lists every Bot's subthreads from the server's list of them, handed-out work too, with each choice's count before the list is read to its end", async () => {
  const { container } = home();
  // "You're driving" first: the person's own, across both Bots, newest first.
  await waitFor(
    () =>
      expect(shownIds(container).slice(0, 3)).toEqual([
        "sub_1",
        "sub_2",
        "sub_3",
      ]),
    { timeout: 3000 },
  );
  // Read from the list of subthreads, not from the conversation list, which holds none of them.
  expect(reads.some(bySubthreads)).toBe(true);
  expect(shownIds(container)).not.toContain("ops_main");
  expect(shownIds(container)).not.toContain(archived.id);

  // Counted by the server on the first page: 47 of the person's, 8 of the Bots', 55 in all.
  await openFilter(container);
  expect(choices()).toEqual({
    "You're driving": "47",
    "Bots are driving": "8",
    "All subthreads": "55",
  });
  // With its second page still unread.
  expect(reads.filter((query) => query.has("cursor")).length).toBe(0);

  // "Bots are driving": the work the Bots handed out, asked of the server by driver.
  await choose("Bots are driving");
  await waitFor(() =>
    expect(shownIds(container)).toEqual([
      "sub_0",
      "sub_7",
      "sub_14",
      "sub_21",
      "sub_28",
      "sub_35",
      "sub_42",
      "sub_49",
    ]),
  );
  expect(
    reads.some((query) => bySubthreads(query) && query.get("driver") === "bot"),
  ).toBe(true);
  cleanup();
});

test("a main chat a server sends on the list of subthreads is never drawn as a subthread", async () => {
  sendsMains = true;
  queryClient.clear();
  try {
    const { container } = home();
    await waitFor(() => expect(shownIds(container)).toContain("sub_1"), {
      timeout: 3000,
    });
    const shown = shownIds(container);
    expect(shown).not.toContain("ops_main");
    expect(shown).not.toContain("success_main");
    // The rows the server sent beside them still are: the newest subthread first.
    expect(shown[0]).toBe("sub_1");
  } finally {
    sendsMains = false;
    cleanup();
    queryClient.clear();
  }
});

/*
 * SEEN IN REAL USE: a subthread a Bot asked the person a question in listed as an ordinary
 * row, with no For review section, and with the Bot's main chat open the list marked a subthread as
 * the one open. The row's own state (listConversations `state`) puts it in For review; only the open
 * conversation's own id marks a row open.
 */
test("a subthread the server says waits on the person is in For review, an approval first; with the main chat open, no row is marked open", async () => {
  const asked = subthreads.find((one) => one.id === "sub_3") as Wire & {
    state?: string;
  };
  const approving = subthreads.find((one) => one.id === "sub_5") as Wire & {
    state?: string;
  };
  asked.state = "input";
  approving.state = "approval";
  /*
   * As staging's server did: the main chat sent on the list too, which drew it marked open. And
   * holding an open question of its own (SEEN IN REAL USE: For review listed the main chat
   * itself): a main chat's question lives in its dock and Inbox, never in For review.
   */
  sendsMains = true;
  const mainAsked = mains[0] as Wire & { state?: string };
  mainAsked.state = "input";
  queryClient.clear();
  // The Bot's main chat open, at its own address, as the app opens it.
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <SubthreadList />
          <Outlet />
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const conversation = createRoute({
    getParentRoute: () => root,
    path: "/channel/$channelId",
    component: () => null,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/channel/ops_main"] }),
    routeTree: root.addChildren([conversation]),
  });
  try {
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
    const review = () =>
      Array.from(
        container.querySelectorAll<HTMLElement>(
          '[data-group="review"] a[data-topic]',
        ),
      ).map((row) => row.dataset.ref);
    await waitFor(() => expect(review()).toEqual(["sub_5", "sub_3"]), {
      timeout: 3000,
    });
    expect(shownIds(container)).not.toContain("sub_3");
    expect(
      container.querySelectorAll('a[data-topic][aria-current="page"]').length,
    ).toBe(0);
  } finally {
    sendsMains = false;
    delete mainAsked.state;
    delete asked.state;
    delete approving.state;
    cleanup();
    queryClient.clear();
  }
});

test("a take over heard on the socket moves the subthread to the person's choice, and the counts with it", async () => {
  const { container } = home();
  await waitFor(() => expect(filterButton(container)).toBeTruthy(), {
    timeout: 3000,
  });
  if (filterButton(container)?.dataset.driverFilter !== "bot") {
    await openFilter(container);
    await choose("Bots are driving");
  }
  await waitFor(() => expect(shownIds(container)).toContain("sub_7"), {
    timeout: 3000,
  });

  // The person takes sub_7 over in another tab: the server says who drives it now, with the run.
  const taken = subthreads.find((one) => one.id === "sub_7") as Wire;
  taken.driver = "person";
  taken.run = 1;
  act(() =>
    applyToLists(queryClient, {
      channelId: taken.id,
      organizationId: HERE,
      lastMessage: null,
      lastMessageAt: null,
      lastMessageAgentId: null,
      summary: taken.summary,
      driver: "person",
      run: 1,
    }),
  );
  await waitFor(() => expect(shownIds(container)).not.toContain("sub_7"));
  expect(shownIds(container)).toContain("sub_0");

  await openFilter(container);
  await waitFor(() =>
    expect(choices()).toEqual({
      "You're driving": "48",
      "Bots are driving": "7",
      "All subthreads": "55",
    }),
  );
  await choose("You're driving");
  await waitFor(() => expect(shownIds(container)).toContain("sub_7"));
  cleanup();
});

/*
 * FOUND ON STAGING (1.5): a shared group chat opened from Home's list, with none of the person's own
 * Bots in it, left nothing chosen in the rail. Opened from Home, it keeps Home's list and Home chosen
 * (the frame's one "opened from Home" rule, `useHomeChosen`), as a subthread opened there does.
 */
/*
 * YOU'RE DRIVING, LIVE, BOTH WAYS (staging, 2 Jan 2027): after Take over of a job, the E2E read
 * found no sign the person drove it. The design: "After takeover ... Show the conversation in You're
 * driving", "a subthread now eligible for You're driving joins its proper bucket", and You're
 * driving is the filter on the Subthreads heading, applied before sectioning and counting. The
 * answer to this tab's own Take over (the dock's, the composer's: one mutation) moves the job into
 * You're driving and its count, with no socket and no reload; its Hand back moves it out.
 */
test("this tab's own Take over moves a Bot's job into You're driving and its count, and Hand back moves it out", async () => {
  queryClient.clear();
  const { container } = home();
  await waitFor(() => expect(filterButton(container)).toBeTruthy(), {
    timeout: 3000,
  });
  if (filterButton(container)?.dataset.driverFilter !== "you") {
    await openFilter(container);
    await choose("You're driving");
  }
  await waitFor(() => expect(shownIds(container)).toContain("sub_1"), {
    timeout: 3000,
  });
  const job = subthreads.find((one) => one.id === "sub_14") as Wire;
  expect(job.driver).toBe("bot");
  expect(shownIds(container)).not.toContain(job.id);
  const counted = async () => {
    await openFilter(container);
    const said = choices();
    await choose("You're driving");
    return said;
  };
  const before = await counted();

  await act(() =>
    new MutationObserver(
      queryClient,
      takeOverMutationOptions(queryClient),
    ).mutate({ conversationId: job.id, expectedRun: job.run ?? 0 }),
  );
  await waitFor(() => expect(shownIds(container)).toContain(job.id));
  await waitFor(async () =>
    expect(await counted()).toEqual({
      "You're driving": String(Number(before["You're driving"]) + 1),
      "Bots are driving": String(Number(before["Bots are driving"]) - 1),
      "All subthreads": before["All subthreads"] ?? null,
    }),
  );

  await act(() =>
    new MutationObserver(
      queryClient,
      handBackMutationOptions(queryClient),
    ).mutate({ conversationId: job.id, expectedRun: job.run ?? 0 }),
  );
  await waitFor(() => expect(shownIds(container)).not.toContain(job.id));
  await waitFor(async () => expect(await counted()).toEqual(before));
  cleanup();
});

test("a shared group chat opened from Home keeps Home chosen and Home's list", async () => {
  sendsGroup = true;
  queryClient.clear();
  const seen: { home: boolean; scope: string; path: string }[] = [];
  function Probe() {
    const shell = useShell();
    const home = useHomeChosen();
    const path = useRouterState({ select: (state) => state.location.pathname });
    seen.push({ home, scope: shell.scope.kind, path });
    return null;
  }
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <SubthreadList />
          <Probe />
          <Outlet />
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/group/$channelId",
    component: () => null,
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => null,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([home, page]),
  });
  try {
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
    const button = () =>
      container.querySelector<HTMLAnchorElement>(
        'a[data-topic][data-ref="grp_shared"]',
      );
    await waitFor(() => expect(button()).toBeTruthy(), { timeout: 3000 });
    act(() => button()?.click());
    await waitFor(() => expect(seen.at(-1)?.path).toBe("/group/grp_shared"));
    await act(() => settleReactWork());
    expect(seen.at(-1)).toEqual({
      home: true,
      scope: "home",
      path: "/group/grp_shared",
    });
  } finally {
    sendsGroup = false;
    cleanup();
    queryClient.clear();
  }
});
