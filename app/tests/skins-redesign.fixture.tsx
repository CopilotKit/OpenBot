import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { queryClient } from "@/query-client";
import { router } from "@/router";
import { applySkin, parseStoredSkin } from "@/skins/store";
import { OrganizationsServed } from "./organizations-served";

/**
 * The whole app, as main.tsx mounts it, for skins-redesign.test.tsx to bundle and load in a real
 * browser: on the real route tree, against a stand-in server whose deployment offers the new design,
 * keeps two Bots with a main chat and two subthreads each, and answers a conversation as its page reads it,
 * with the skin `?skin=` names saved on the person's account (and cached on the device, as the page's
 * first paint reads it). Every socket or event stream the app opens is counted in `window.live`, so
 * the test can hold a skin to the one live connection the frame opens.
 */
const params = new URLSearchParams(location.search);
const skin = parseStoredSkin(params.get("skin"));
const ORG = { id: "org_acme", slug: "acme", name: "Acme" };
const ORGANIZATIONS = new OrganizationsServed([{ ...ORG, role: "owner" }], {
  canCreate: true,
});
const unanswered: string[] = [];
const live: string[] = [];
Object.assign(window, { unanswered, live });

// The first paint, as index.html's script does it: the device's cached skin.
applySkin(skin, {
  setStoredValue: (key, value) => localStorage.setItem(key, value),
  setRootSkin: (id) => {
    if (id) document.documentElement.dataset.skin = id;
    else delete document.documentElement.dataset.skin;
  },
});

// Atlas has a finish somebody chose, one its seed never gives, so a place that draws it from its seed
// (or as a face) shows a different Bot from the rest of the screen.
const bots = [
  { id: "bot_atlas", name: "Atlas", avatarSeed: "atlas", finish: "cobalt" },
  { id: "bot_juno", name: "Juno", avatarSeed: "juno", finish: null },
];
const at = "2026-12-30T12:00:00.000Z";
const conversations = bots.flatMap((bot) =>
  [0, 1, 2].map((n) => ({
    id: `${bot.id}_c${n}`,
    name: bot.name,
    botIds: [bot.id],
    threadId: `${bot.id}_t${n}`,
    active: true,
    lastMessageAt: at,
    summary: `${bot.name} subthread ${n + 1}`,
    opening: null,
    lastMessage: "Done.",
    lastMessageBotId: bot.id,
    createdAt: at,
    pinned: false,
    pinRank: null,
    archivedAt: null,
    driver: "person",
    lastReadAt: at,
    canRename: true,
    task: false,
    work: [],
    main: n === 0,
    // A subthread goes back to its Bot's main chat.
    originConversationId: n === 0 ? null : `${bot.id}_c0`,
  })),
);

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ status, code, title: code }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

const realFetch = globalThis.fetch;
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
  if (listed) {
    await (window as Window & { organizationsPending?: Promise<void> })
      .organizationsPending;
    return Response.json(listed);
  }
  if (path.endsWith("/deployment"))
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      // `&redesign=0`: today's design, for the pictures beside the new one.
      ...(params.get("redesign") === "0"
        ? {}
        : { redesign: true, personalOrder: true, mainConversations: true }),
    });
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  const org = `/api/v2/organizations/${ORG.id}`;
  if (path === `${org}/people/me`)
    return Response.json({
      person: {
        id: "dana",
        email: "dana@example.com",
        name: "Dana Fresh",
        needsName: false,
        image: null,
        role: "admin",
        onboarding: null,
      },
      openbotVersion: "main-20261231-1",
    });
  // The skin saved on the person's account: the choice carries over from today's design.
  if (method === "GET" && path === `${org}/people/me/preferences`)
    return Response.json({
      messageListEmphasis: "thread",
      selfHostBannerDismissed: true,
      dismissedNotices: [],
      noticesDue: [],
      skin,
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
        lastConversationAt: at,
        builtIn: true,
        runsOnOpenBotModel: true,
        keyFromOpenBot: true,
        isolationActive: false,
        isolationOffReason: null,
      })),
      nextCursor: null,
    });
  if (method === "GET" && path === `${org}/bot-order`)
    return Response.json({
      entries: bots.map((bot) => ({
        kind: "bot",
        bot: { botId: bot.id, pinned: false, placed: true },
      })),
    });
  if (method === "GET" && path === `${org}/conversations`) {
    const botId = url.searchParams.get("botId");
    return Response.json({
      conversations: conversations.filter(
        (row) => !botId || row.botIds.includes(botId),
      ),
      nextCursor: null,
    });
  }
  // One conversation, as the conversation page reads it, and opening it marks it read.
  const read = new RegExp(`^${org}/conversations/([^/]+)/mark-read$`).exec(
    path,
  );
  if (method === "POST" && read) return new Response(null, { status: 204 });
  const one = new RegExp(`^${org}/conversations/([^/]+)$`).exec(path);
  if (method === "GET" && one) {
    const row = conversations.find((each) => each.id === one[1]);
    if (!row) return problem(404, "CONVERSATION_NOT_FOUND");
    return Response.json({ conversation: { ...row, members: [] } });
  }
  // What was said in it: a question and the Bot's answer, so a transcript is drawn in the skin.
  const said = /^\/api\/copilotkit\/threads\/([^/]+)\/messages$/.exec(path);
  if (method === "GET" && said)
    return Response.json({
      messages: [
        {
          id: `${said[1]}_ask`,
          role: "user",
          content: "What's on for this week?",
        },
        {
          id: `${said[1]}_answer`,
          role: "assistant",
          content:
            "Three things: the launch review on Tuesday, the hiring sync on Wednesday, and the quarterly numbers, due Friday.",
        },
      ],
    });
  if (method === "GET" && path.endsWith("/voice-sessions"))
    return Response.json({ sessions: [], nextCursor: null });
  unanswered.push(`${method} ${path}`);
  return problem(404, "NOT_FOUND");
}

/** No socket answers here; each one opened is counted. */
class CountedWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 3;
  onclose = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  constructor(url: string | URL) {
    super();
    live.push(`socket ${new URL(String(url), location.origin).pathname}`);
  }
  close() {}
  send() {}
}
globalThis.WebSocket = CountedWebSocket as unknown as typeof WebSocket;

class CountedEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = 2;
  onerror = null;
  onmessage = null;
  onopen = null;
  constructor(url: string | URL) {
    super();
    live.push(`stream ${new URL(String(url), location.origin).pathname}`);
  }
  close() {}
}
globalThis.EventSource = CountedEventSource as unknown as typeof EventSource;

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} context={{ queryClient }} />
    </QueryClientProvider>,
  );
