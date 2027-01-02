import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { IconHome } from "@/components/icons";
import { PhoneTabBar } from "@/components/redesign-phone/tab-bar";
import { RedesignFrame, swipeToPin } from "@/components/redesign-shell/frame";
import { useOpenPhoneList } from "@/components/redesign-shell/side-panel/phone-list";
import type { WrapRow } from "@/components/redesign-shell/subthread-list/row";
import { queryClient } from "@/query-client";
import { router } from "@/router";
import { OrganizationsServed } from "./organizations-served";

/**
 * The whole app as main.tsx mounts it, on the real route tree, for redesign-list.test.tsx to bundle
 * and load in a real browser, with the new design switched on and personal order kept. The server is
 * a stand-in that keeps two Bots' subthreads and answers what the subthread list reads and writes:
 * listConversations with its Bot, archived, driver, limit and cursor; updateConversation's pinned and
 * archived; placePinnedConversation; and deleteConversation, which drops it from every list and
 * keeps its Idempotency-Key as `key`. Every write is kept in `window.writes`, every list read's
 * query in `window.reads`, and anything it doesn't answer in `window.unanswered`.
 *
 * `?frame=phone` mounts the real frame around a page with one button, which opens the phone's
 * Subthreads full screen in the side panel as the Subthreads tab will, each row in a stand-in swipe;
 * another opens the phone's Bots in its place. `window.appNavigate(href)` moves within the app.
 */
const ACME = { id: "org_acme", slug: "acme", name: "Acme" };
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
  lastMessagePersonId?: string | null;
  unreadMentions?: number;
  createdAt: string;
  pinned: boolean;
  pinRank: string | null;
  archivedAt: string | null;
  driver: "person" | "bot";
  lastReadAt: string | null;
  canRename: boolean;
  task: boolean;
  state?: "approval" | "input";
  work: never[];
  shared?: true;
  others?: { names: string[]; more: number };
};

const bots = [
  { id: "bot_atlas", name: "Atlas", avatarSeed: "atlas" },
  { id: "bot_juno", name: "Juno", avatarSeed: "juno" },
];
const minute = 60_000;
const now = Date.parse("2026-12-30T12:00:00Z");
const conversations: Wire[] = [];
function add(botId: string, index: number, pinRank: string | null) {
  const at = new Date(now - index * minute).toISOString();
  conversations.push({
    id: `${botId}_c${index}`,
    name: botId,
    botIds: [botId],
    threadId: `${botId}_t${index}`,
    active: true,
    lastMessageAt: at,
    summary: `${botId === "bot_atlas" ? "Atlas" : "Juno"} subthread ${index}`,
    opening: null,
    lastMessage: "Done.",
    lastMessageBotId: botId,
    createdAt: at,
    pinned: pinRank !== null,
    pinRank,
    archivedAt: null,
    // Even rows the person drives, odd rows a Bot does.
    driver: index % 2 === 0 ? "person" : "bot",
    lastReadAt: at,
    canRename: true,
    task: false,
    work: [],
  });
}
// Atlas: three pins the person drives, then sixty more, enough that the list draws only some.
add("bot_atlas", 100, "a");
add("bot_atlas", 102, "b");
add("bot_atlas", 104, "c");
for (let index = 0; index < 60; index += 1) add("bot_atlas", index, null);
for (let index = 0; index < 4; index += 1) add("bot_juno", index, null);
/*
 * Juno's two the person drives: a colleague @mentioned the person since they last read them, three
 * times in one and a hundred and twenty in the other.
 */
for (const [index, mentions] of [
  [0, 3],
  [2, 120],
] as const) {
  const row = conversations.find((each) => each.id === `bot_juno_c${index}`);
  if (!row) continue;
  row.lastReadAt = new Date(now - (index + 30) * minute).toISOString();
  row.lastMessageBotId = null;
  row.lastMessagePersonId = "sam";
  row.unreadMentions = mentions;
}

// First-page cases. Home on an older server filters the roster here.
const pages = new URLSearchParams(location.search).get("pages");
if (pages) {
  conversations.length = 0;
  // The organization allows 50 pins. Every subsequent row can still need the person's attention.
  const count = pages === "full" ? 1000 : pages === "hidden" ? 101 : 51;
  for (let index = 0; index < count; index++) {
    const first = index < 50;
    const pin = first && !["review", "hidden", "held"].includes(pages);
    add("bot_atlas", index, pin ? String(index + 10) : null);
    const row = conversations[index];
    if (!row) continue;
    row.driver = pages === "hidden" && index < 100 ? "bot" : "person";
    if (first && pages === "review") row.state = "approval";
    // The next page of approvals sorts ahead of the first page of questions.
    if (pages === "full" && (!first || index === 19))
      row.state = index >= 100 && index < 150 ? "approval" : "input";
  }
}

// `empty=1`: a person with no subthreads at all, for the empty list.
if (new URLSearchParams(location.search).has("empty")) conversations.length = 0;
// `botsonly=1`: Bots drive every subthread, so You're driving leaves nothing.
if (new URLSearchParams(location.search).has("botsonly"))
  for (const each of conversations) {
    each.driver = "bot";
    each.pinned = false;
    each.pinRank = null;
  }
/*
 * `shared=1`: a colleague started a shared conversation with their own Bot first and Juno second and
 * added the person, and nobody has written in it yet: no name, no first words. The server names who
 * else is in it (`others`), and the list calls it by them.
 */
if (new URLSearchParams(location.search).has("shared")) {
  add("bot_juno", 5, null);
  const row = conversations.at(-1);
  if (row)
    Object.assign(row, {
      id: "shared_unnamed",
      name: "Their Bot, Juno",
      botIds: ["bot_theirs", "bot_juno"],
      summary: null,
      lastMessage: null,
      lastMessageBotId: null,
      lastMessageAt: new Date(now - 30_000).toISOString(),
      driver: "person",
      shared: true,
      others: { names: ["Jordan Rivera", "Juno"], more: 0 },
    });
}
// `long=1`: a person and an organization with long names, as the account menu meets them.
const longNames = new URLSearchParams(location.search).has("long");

/*
 * `&review=1`: the server serves Inbox, and two of Juno's subthreads wait on the person on their
 * Tasks list, an approval and a question, so For review fills. Dismiss and restore are kept as the
 * server keeps them: for the person, the list leaving a dismissed entry out and its history listing it.
 */
const reviewScene = new URLSearchParams(location.search).has("review");
/*
 * `?served=1`: the server lists the new design's subthreads itself (getDeployment `subthreadList`):
 * listConversations with `subthreads` answers every Bot's (or one Bot's) subthreads, not archived,
 * narrowed by driver, its first page counting each driver. The conversation list holds none of them,
 * as on a real server, where they are a main chat's.
 */
const servedScene = new URLSearchParams(location.search).has("served");
// In the reopen scene Juno has both For review and an ordinary subthread. Its two other
// person-driven rows are the waiting requests below.
if (servedScene && reviewScene && !pages) add("bot_juno", 4, null);
const waiting = [
  {
    id: "question:juno_plan",
    conversationId: "bot_juno_c2",
    ask: "question",
    title: "Which plan should the signup page lead with?",
  },
  {
    id: "approval:juno_share",
    conversationId: "bot_juno_c0",
    ask: "approval",
    title: "Share the report with Marketing",
  },
].map((one, index) => ({
  ...one,
  kind: one.id.slice(0, one.id.indexOf(":")),
  sourceId: one.id.slice(one.id.indexOf(":") + 1),
  state: "needs_you",
  speed: "today",
  rank: index + 1,
  detail: null,
  bots: [{ id: "bot_juno", name: "Juno", role: "holder" }],
  taskId: null,
  link: null,
  sourceApp: null,
  waitingOn: null,
  looksDone: null,
  returnedAt: null,
  raisedAt: new Date(now - 40 * minute).toISOString(),
  updatedAt: new Date(now - 40 * minute).toISOString(),
  doneAt: null,
  pausedRun: null,
  feedback: null,
  later: null,
}));
const dismissed = new Set<string>();

type Seen = { method: string; path: string; body: unknown; key?: string };
const writes: Seen[] = [];
const reads: Record<string, string>[] = [];
const unanswered: string[] = [];
Object.assign(window, { writes, reads, unanswered });

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ status, code, title: code }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

/** Pins by their rank, then everything else newest first, as the server orders a Bot's list. */
function ordered(rows: Wire[]): Wire[] {
  return [...rows].sort((one, other) => {
    if (one.pinned !== other.pinned) return one.pinned ? -1 : 1;
    if (one.pinned && one.pinRank !== other.pinRank)
      return (one.pinRank ?? "~") < (other.pinRank ?? "~") ? -1 : 1;
    return (other.lastMessageAt ?? "").localeCompare(one.lastMessageAt ?? "");
  });
}

/** The pins of every Bot in rank order, and a rank between two neighbours. */
function place(
  id: string,
  request: { after?: string | null; before?: string | null },
) {
  const pins = ordered(conversations.filter((row) => row.pinned)).filter(
    (row) => row.id !== id,
  );
  const moved = conversations.find((row) => row.id === id);
  if (!moved?.pinned) return null;
  let at: number;
  if ("after" in request)
    at =
      request.after === null
        ? 0
        : pins.findIndex((row) => row.id === request.after) + 1;
  else
    at =
      request.before === null
        ? pins.length
        : pins.findIndex((row) => row.id === request.before);
  pins.splice(at, 0, moved);
  // Ranked again from scratch: "a", "b", "c"... The stand-in's ranks need only compare right.
  pins.forEach((row, index) => {
    row.pinRank = String.fromCharCode(97 + index);
  });
  return pins.map((row) => ({ conversationId: row.id, pinRank: row.pinRank }));
}

const realFetch = globalThis.fetch;
const ORGANIZATIONS = new OrganizationsServed(
  [
    {
      ...ACME,
      name: longNames ? "Personal workspace" : ACME.name,
      role: "owner",
    },
  ],
  { canCreate: true },
);

globalThis.fetch = Object.assign(answer, { preconnect: realFetch.preconnect });

async function answer(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const method = (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
  const path = url.pathname;
  const listed = ORGANIZATIONS.answer(input, init);
  if (listed) return Response.json(listed);
  const text =
    typeof init?.body === "string"
      ? init.body
      : input instanceof Request
        ? await input.clone().text()
        : "";
  const body = text ? JSON.parse(text) : undefined;
  if (path.endsWith("/deployment"))
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      redesign: true,
      personalOrder: true,
      ...(reviewScene ? { inbox: true } : {}),
      ...(servedScene ? { subthreadList: true } : {}),
    });
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  const org = `/api/v2/organizations/${ACME.id}`;
  if (path === `${org}/people/me`)
    return Response.json({
      person: {
        id: "dana",
        // As long as the design's 264px account panel shows whole; a longer one ends in an ellipsis.
        email: longNames ? "riley.walk@example.com" : "dana@example.com",
        name: longNames ? "Riley Walkthrough" : "Dana Fresh",
        needsName: false,
        image: null,
        role: "admin",
        onboarding: null,
      },
      openbotVersion: "main-20261230-1",
    });
  if (method === "GET" && path === `${org}/bots`)
    return Response.json({
      bots: bots.map((bot) => ({
        ...bot,
        title: "",
        roleDescription: "",
        visibility: "private",
        hidden: false,
        pinned: false,
        systemOwned: false,
        endpoint: null,
        hasAuth: false,
        hasCallbackToken: false,
        isolated: false,
        canManage: true,
        mine: true,
        assignedToMe: false,
        lastConversationAt: new Date(now).toISOString(),
        builtIn: true,
        runsOnOpenBotModel: true,
        keyFromOpenBot: true,
        isolationActive: false,
        isolationOffReason: null,
      })),
      nextCursor: null,
    });
  // The person put Juno above Atlas: not the order by name or by use, so a list in their order shows.
  if (method === "GET" && path === `${org}/bot-order`)
    return Response.json({
      entries: ["bot_juno", "bot_atlas"].map((botId) => ({
        kind: "bot",
        bot: { botId, pinned: false, placed: true },
      })),
    });
  if (method === "GET" && path === `${org}/conversations`) {
    const query = Object.fromEntries(url.searchParams);
    reads.push(query);
    const listing = query.subthreads === "true";
    if (servedScene && !listing)
      return Response.json({ conversations: [], nextCursor: null });
    let rows = conversations;
    if (query.botId)
      rows = rows.filter((row) => row.botIds.includes(query.botId));
    if (query.archived === "false")
      rows = rows.filter((row) => !row.archivedAt);
    if (query.archived === "true") rows = rows.filter((row) => row.archivedAt);
    // Counted before the driver narrows it, as the server counts them.
    const counted = {
      person: rows.filter((row) => row.driver === "person").length,
      bot: rows.filter((row) => row.driver === "bot").length,
      all: rows.length,
    };
    if (query.driver) rows = rows.filter((row) => row.driver === query.driver);
    rows = ordered(rows);
    const from = Number(query.cursor ?? 0);
    if (pages === "error" && from > 0) return problem(400, "INVALID_CURSOR");
    if (pages === "held" && from > 0)
      await new Promise<void>((resolve) => {
        Object.assign(window, { releasePage: () => resolve() });
      });
    const limit = Number(query.limit ?? (pages ? 50 : 100));
    const page = rows.slice(from, from + limit);
    return Response.json({
      conversations: page,
      nextCursor:
        pages === "repeated" && from > 0
          ? String(from)
          : from + limit < rows.length
            ? String(from + limit)
            : null,
      ...(listing && from === 0 ? { driverCounts: counted } : {}),
    });
  }
  const taskList = `${org}/people/me/task-list`;
  if (reviewScene && method === "GET" && path === taskList) {
    const entries = waiting.filter((one) => !dismissed.has(one.id));
    return Response.json({
      entries,
      counts: {
        needsYou: entries.length,
        beingHandled: 0,
        done: 0,
        now: 0,
        later: 0,
      },
      nextCursor: null,
      unavailable: [],
      day: {
        date: "2026-12-30",
        timeZone: "UTC",
        startsAt: "2026-12-30T00:00:00.000Z",
        endsAt: "2026-12-31T00:00:00.000Z",
      },
    });
  }
  if (reviewScene && method === "GET" && path === `${taskList}/history`)
    return Response.json({
      entries:
        url.searchParams.get("view") === "dismissed"
          ? waiting
              .filter((one) => dismissed.has(one.id))
              .map((one) => ({ ...one, state: "dismissed" }))
          : [],
      nextCursor: null,
    });
  const change = new RegExp(`^${taskList}/([^/]+)/(dismiss|restore)$`).exec(
    decodeURIComponent(path),
  );
  if (reviewScene && method === "POST" && change) {
    writes.push({ method, path: decodeURIComponent(path), body });
    const entry = waiting.find((one) => one.id === change[1]);
    if (!entry) return problem(404, "TASK_LIST_ENTRY_NOT_FOUND");
    if (change[2] === "dismiss") dismissed.add(entry.id);
    else dismissed.delete(entry.id);
    return Response.json({
      ...entry,
      state: change[2] === "dismiss" ? "dismissed" : "needs_you",
    });
  }
  // Opening a conversation marks it read, as the server keeps it: read now, no mentions left.
  const read = new RegExp(`^${org}/conversations/([^/]+)/mark-read$`).exec(
    path,
  );
  if (method === "POST" && read) {
    writes.push({ method, path, body });
    const row = conversations.find((each) => each.id === read[1]);
    if (!row) return problem(404, "CONVERSATION_NOT_FOUND");
    row.lastReadAt = new Date().toISOString();
    row.unreadMentions = 0;
    return new Response(null, { status: 204 });
  }
  const one = new RegExp(`^${org}/conversations/([^/]+)(/pin-position)?$`).exec(
    path,
  );
  if (one) {
    const row = conversations.find((each) => each.id === one[1]);
    if (!row) return problem(404, "CONVERSATION_NOT_FOUND");
    if (method === "GET" && !one[2])
      return Response.json({ conversation: { ...row, members: [] } });
    if (method === "DELETE" && !one[2]) {
      const key =
        new Headers(
          init?.headers ??
            (input instanceof Request ? input.headers : undefined),
        ).get("Idempotency-Key") ?? "";
      writes.push({ method, path, body, key });
      conversations.splice(conversations.indexOf(row), 1);
      return new Response(null, { status: 204 });
    }
    if (method === "PATCH" && !one[2]) {
      writes.push({ method, path, body });
      if (typeof body?.pinned === "boolean") {
        if (
          body.pinned &&
          !row.pinned &&
          conversations.filter((one) => one.pinned).length >= 50
        )
          return problem(409, "PIN_LIMIT_REACHED");
        row.pinned = body.pinned;
        row.pinRank = body.pinned
          ? String.fromCharCode(
              98 +
                Math.max(
                  0,
                  ...conversations
                    .filter((each) => each.pinned && each.pinRank)
                    .map((each) => (each.pinRank ?? "a").charCodeAt(0) - 97),
                ),
            )
          : null;
      }
      if (typeof body?.archived === "boolean")
        row.archivedAt = body.archived ? new Date().toISOString() : null;
      return Response.json({ conversation: { ...row, members: [] } });
    }
    if (method === "PUT" || method === "POST") {
      writes.push({ method, path, body });
      const pins = place(row.id, body ?? {});
      if (!pins) return problem(409, "CONVERSATION_NOT_PINNED");
      return Response.json({ pins });
    }
  }
  unanswered.push(`${method} ${path}`);
  return problem(404, "NOT_FOUND");
}

/** No socket: nothing here answers one. */
class OfflineWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 3;
  onclose = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  close() {}
  send() {}
}
globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;

/**
 * A phone's swipe as the Subthreads tab will wrap each row in one: here its Pin action is a plain
 * button at the row's end, so the test can take it.
 */
const swipe: WrapRow = (row, { pinned, togglePin }) => (
  <div data-swipe="" style={{ position: "relative" }}>
    {row}
    <button
      aria-label={pinned ? "Unpin" : "Pin"}
      data-swipe-pin=""
      onClick={togglePin}
      style={{
        position: "absolute",
        insetInlineEnd: 0,
        top: 0,
        width: 4,
        height: 4,
        opacity: 0,
      }}
      type="button"
    />
  </div>
);

/** `?frame=phone`: the real frame, around a page whose button opens the phone's Subthreads. */
function PhonePage() {
  const openPhoneList = useOpenPhoneList();
  return (
    <main className="p-16">
      <button
        id="open-subthreads"
        onClick={() => openPhoneList("chats", { wrapRow: swipe })}
        type="button"
      >
        Subthreads
      </button>
      <button
        id="open-phone-rows"
        onClick={() => openPhoneList("chats", { wrapRow: swipeToPin })}
        type="button"
      >
        Subthreads, as the phone shell opens them
      </button>
      <button
        id="open-phone-bots"
        onClick={() => openPhoneList("bots")}
        type="button"
      >
        Bots
      </button>
      <button
        id="open-phone-tab"
        onClick={() =>
          openPhoneList("chats", {
            // The phone shell's head and foot: its Home button and the tab bar.
            phoneHeader: (
              <button
                aria-label="Home"
                className="phone-home"
                data-phone-home=""
                type="button"
              >
                <IconHome aria-hidden="true" />
              </button>
            ),
            phoneFooter: <PhoneTabBar current="subthreads" onTab={() => {}} />,
          })
        }
        type="button"
      >
        Subthreads, from the phone's tab bar
      </button>
    </main>
  );
}

const frameRoot = createRootRoute({ component: RedesignFrame });
const frameRouter = createRouter({
  routeTree: frameRoot.addChildren([
    createRoute({
      getParentRoute: () => frameRoot,
      path: "/",
      component: PhonePage,
    }),
  ]),
});

/*
 * Moves within the app as a link does, with nothing read again that is still fresh: how a list is
 * left and opened again with its rows already read.
 */
declare global {
  interface Window {
    appNavigate?: (href: string) => Promise<void>;
  }
}
window.appNavigate = (href) => router.navigate({ href });

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      {new URLSearchParams(location.search).get("frame") === "phone" ? (
        <RouterProvider router={frameRouter as never} />
      ) : (
        <RouterProvider router={router} context={{ queryClient }} />
      )}
    </QueryClientProvider>,
  );
