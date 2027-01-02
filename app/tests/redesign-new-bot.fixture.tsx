import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import type { BotOrder, Conversation } from "@/lib/api/generated/model";
import { queryClient } from "@/query-client";
import { router } from "@/router";
import { OrganizationsServed } from "./organizations-served";
import { storedPage } from "./stored-thread";

/**
 * The whole app as main.tsx mounts it, on the real route tree, for redesign-new-bot-browser.test.tsx
 * to load in a real browser: a server that offers the new design and keeps each person's own order,
 * for a person with three Bots. Atlas and Juniper were placed by the person; Ledger never was.
 *
 * The server's order is its own rule (its answer to getBotOrder): pinned first, then the
 * placed Bots by their place, then the Bots nobody placed, newest first. So a Bot just made comes
 * after the placed ones and before Ledger.
 *
 * `window.toolMakes(name)` makes a Bot the way a Bot tool does (manage_bot, create_bot): the server
 * makes it and says so on the person's socket (`dataChanged` of kind `bots`), and nothing else.
 */
const ACME = { id: "org_acme", slug: "acme", name: "Acme" };
const ORGANIZATIONS = new OrganizationsServed([{ ...ACME, role: "owner" }], {
  canCreate: true,
});
const ORG = `/api/v2/organizations/${ACME.id}`;

type Bot = {
  id: string;
  name: string;
  title: string;
  roleDescription: string;
  avatarSeed: string;
  finish: string | null;
  mine: true;
  pinned: false;
  hidden: false;
  assignedToMe: false;
  visibility: "private";
  createdAt: string;
  /** Given a place by the person. */
  placed: boolean;
};

let made = 0;
function bot(name: string, createdAt: string, placed: boolean): Bot {
  return {
    id: name.toLowerCase().replace(/\W+/g, "-"),
    name,
    title: `${name} helps`,
    roleDescription: "Keep answers concise. Ask me before making changes.",
    avatarSeed: name.toLowerCase(),
    finish: null,
    mine: true,
    pinned: false,
    hidden: false,
    assignedToMe: false,
    visibility: "private",
    createdAt,
    placed,
  };
}

const bots: Bot[] = [
  bot("Atlas", "2026-11-01T09:00:00.000Z", true),
  bot("Juniper", "2026-11-02T09:00:00.000Z", true),
  bot("Ledger", "2026-11-03T09:00:00.000Z", false),
];

/** The server's order: placed Bots by their place, then the rest newest first. */
function order(): BotOrder {
  const placed = bots.filter((each) => each.placed);
  const rest = bots
    .filter((each) => !each.placed)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return {
    entries: [...placed, ...rest].map((each) => ({
      kind: "bot" as const,
      bot: { botId: each.id, pinned: false, placed: each.placed },
    })),
  };
}

/** A Bot the server has just made, newest of all. */
function make(name: string, finish: string | null = null): Bot {
  made += 1;
  const one = {
    ...bot(
      name,
      new Date(Date.UTC(2026, 11, 31, 12, made)).toISOString(),
      false,
    ),
    finish,
  };
  bots.push(one);
  return one;
}

function mainChat(botId: string): Conversation {
  return {
    id: `main-${botId}`,
    name: bots.find((each) => each.id === botId)?.name ?? botId,
    botIds: [botId],
    threadId: `thread-main-${botId}`,
    active: true,
    lastMessageAt: null,
    main: true,
  };
}

const unanswered: string[] = [];
const reads: string[] = [];
Object.assign(window, { unanswered, reads });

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
  if (listed) return Response.json(listed);
  reads.push(`${method} ${path}`);
  const text =
    init?.body ??
    (input instanceof Request ? await input.clone().text() : null);
  const body = typeof text === "string" && text ? JSON.parse(text) : null;

  if (path.endsWith("/deployment"))
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      redesign: true,
      personalOrder: true,
      builtInBots: true,
      mainConversations: true,
      dataChanged: ["bots"],
    });
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  if (path === `${ORG}/people/me`)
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
  if (method === "GET" && path === `${ORG}/bots`)
    return Response.json({
      bots: bots.map(({ placed: _, ...each }) => each),
      nextCursor: null,
    });
  if (method === "POST" && path === `${ORG}/bots`) {
    const { placed: _, ...one } = make(
      String(body?.name ?? "New Bot"),
      body?.finish ?? null,
    );
    return Response.json({ bot: one }, { status: 201 });
  }
  const single = path.match(/\/bots\/([^/]+)$/);
  if (method === "GET" && single) {
    const one = bots.find((each) => each.id === single[1]);
    if (!one) return problem(404, "NOT_FOUND");
    const { placed: _, ...shown } = one;
    return Response.json({ bot: shown });
  }
  if (method === "GET" && path === `${ORG}/conversations`)
    return Response.json({ conversations: [], nextCursor: null });
  if (method === "GET" && path === `${ORG}/people/me/bot-attention`)
    return Response.json({ attention: [], lastPingId: null, nextCursor: null });
  if (method === "GET" && path === `${ORG}/bot-order`)
    return Response.json(order());
  const main = path.match(/\/bots\/([^/]+)\/main-conversation$/);
  if (method === "POST" && main)
    return Response.json({
      conversation: mainChat(decodeURIComponent(main[1] ?? "")),
      created: true,
    });
  const opened = path.match(/\/conversations\/main-([^/]+)$/);
  if (method === "GET" && opened)
    return Response.json({
      conversation: mainChat(decodeURIComponent(opened[1] ?? "")),
    });
  // A new Bot's main chat has nothing said in it yet.
  if (method === "GET" && /\/threads\/[^/]+\/messages$/.test(path))
    return Response.json(storedPage([], url.searchParams));
  if (method === "GET" && /\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return Response.json({ sessions: [], nextCursor: null });
  if (method === "GET" && /\/conversations\/[^/]+\/refused-turns$/.test(path))
    return Response.json({ refusedTurns: [], nextCursor: null });
  unanswered.push(`${method} ${path}`);
  return problem(404, "NOT_FOUND");
}

/** The person's events socket: open, and saying only what the test asks it to. */
class ServerSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static opened: ServerSocket[] = [];
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 0;
  onclose: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  readonly url: string;
  constructor(url: string | URL) {
    super();
    this.url = String(url);
    ServerSocket.opened.push(this);
    setTimeout(() => {
      this.readyState = 1;
      const event = new Event("open");
      this.onopen?.(event);
      this.dispatchEvent(event);
    }, 0);
  }
  close() {
    this.readyState = 3;
  }
  send() {}
  say(frame: unknown) {
    const event = new MessageEvent("message", { data: JSON.stringify(frame) });
    this.onmessage?.(event);
    this.dispatchEvent(event);
  }
}
globalThis.WebSocket = ServerSocket as unknown as typeof WebSocket;

/** A Bot tool makes a Bot: the server makes it and tells the person's open sockets. */
function toolMakes(name: string): string {
  const one = make(name);
  for (const socket of ServerSocket.opened)
    if (socket.readyState === 1)
      socket.say({ changed: ["bots"], organizationId: ACME.id, botId: one.id });
  return one.id;
}
Object.assign(window, { toolMakes });

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} context={{ queryClient }} />
    </QueryClientProvider>,
  );
