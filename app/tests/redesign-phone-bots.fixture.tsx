import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { PhoneTabBar } from "@/components/redesign-phone";
import { useOpenPhoneList } from "@/components/redesign-shell/side-panel/phone-list";
import type { Conversation } from "@/lib/api/generated/model";
import { applyPlace } from "@/lib/sidebar-layout/rail-order";
import type {
  BotOrder,
  PlaceBotInOrderRequest,
} from "@/lib/sidebar-layout/types";
import { queryClient } from "@/query-client";
import { router } from "@/router";
import { OrganizationsServed } from "./organizations-served";

/**
 * The whole app as main.tsx mounts it, on the real route tree, for redesign-phone-bots.test.tsx to
 * load in a real browser at a phone's size: a server that offers the new design and keeps each
 * person's own order, for a person with six Bots in one plain list (the design's phone Bots scene).
 * A move is applied to the order as the server keeps it and the new order answered. Every write is
 * kept in `window.sent`; anything else is the API's plain not found, kept in `window.unanswered`.
 *
 * The test's bundle draws `PhoneBotsTab` in the frame where the rails' toggle sits: it opens the Bots
 * tab's panel once, with the phone's tab bar at its foot, as the phone shell does.
 *
 * At `/?grouped`, Atlas and Juniper are in the person's group Research, above the other four.
 */
const ACME = { id: "org_acme", slug: "acme", name: "Acme" };
const ORGANIZATIONS = new OrganizationsServed([{ ...ACME, role: "owner" }], {
  canCreate: true,
});
const ORG = `/api/v2/organizations/${ACME.id}`;
const NAMES = ["Atlas", "Juniper", "Ledger", "Scout", "Harbor", "Quill"];
const ROLES = [
  "Research and briefings",
  "",
  "Books and invoices",
  "Code and reliability",
  "Campaigns and newsletters",
  "",
];
const BOTS = NAMES.map((name, i) => ({
  id: name.toLowerCase(),
  name,
  title: `${name} helps`,
  roleDescription: ROLES[i] ?? "",
  avatarSeed: name.toLowerCase(),
  hidden: false,
  pinned: i === 4,
  mine: true,
}));

const entryOf = (bot: (typeof BOTS)[number]) => ({
  botId: bot.id,
  pinned: bot.pinned,
  placed: true,
});
const GROUPED = new URLSearchParams(location.search).has("grouped");
let order: BotOrder = GROUPED
  ? {
      entries: [
        {
          kind: "group" as const,
          group: {
            id: "research",
            name: "Research",
            folded: false,
            bots: BOTS.slice(0, 2).map(entryOf),
            createdAt: "2026-12-30T09:00:00.000Z",
            updatedAt: "2026-12-30T09:00:00.000Z",
          },
        },
        ...BOTS.slice(2).map((bot) => ({
          kind: "bot" as const,
          bot: entryOf(bot),
        })),
      ],
    }
  : {
      entries: BOTS.map((bot) => ({ kind: "bot" as const, bot: entryOf(bot) })),
    };

type Sent = { method: string; path: string; body: unknown };
const sent: Sent[] = [];
const unanswered: string[] = [];
Object.assign(window, { sent, unanswered });

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ status, code, title: code }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

const attention = BOTS.map((bot, i) => ({
  botId: bot.id,
  name: bot.name,
  // Juniper asks something; Ledger has two unread.
  questions: i === 1 ? 1 : 0,
  approvals: 0,
  handoffs: 0,
  unread: i === 2 ? 2 : 0,
  paused: false,
  notify: "all",
  items: 0,
  tasks: { needsInput: 0, failed: 0, replies: 0 },
  waitingIn: [],
}));

function mainChat(botId: string): Conversation {
  return {
    id: `main-${botId}`,
    name: BOTS.find((bot) => bot.id === botId)?.name ?? botId,
    botIds: [botId],
    threadId: `thread-main-${botId}`,
    active: true,
    lastMessageAt: null,
    main: true,
  };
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
  const text =
    init?.body ??
    (input instanceof Request ? await input.clone().text() : null);
  const body = typeof text === "string" && text ? JSON.parse(text) : null;
  if (method !== "GET" && /\/(bot-order|bot-groups)(\/|$)/.test(path))
    sent.push({ method, path, body });

  if (path.endsWith("/deployment"))
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      redesign: true,
      personalOrder: true,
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
  // The person hid none of their Bots.
  if (method === "GET" && path === `${ORG}/bots`)
    return Response.json({
      bots: url.searchParams.get("hidden") === "true" ? [] : BOTS,
      nextCursor: null,
    });
  if (method === "GET" && path === `${ORG}/conversations`)
    return Response.json({ conversations: [], nextCursor: null });
  if (method === "GET" && path === `${ORG}/people/me/bot-attention`)
    return Response.json({ attention, lastPingId: null, nextCursor: null });
  if (method === "GET" && path === `${ORG}/bot-order`)
    return Response.json(order);
  // Pressing a Bot opens its main chat with the person, which each Bot already has.
  const main = path.match(/\/bots\/([^/]+)\/main-conversation$/);
  if (method === "POST" && main)
    return Response.json({
      conversation: mainChat(decodeURIComponent(main[1] ?? "")),
      created: false,
    });
  const opened = path.match(/\/conversations\/main-([^/]+)$/);
  if (method === "GET" && opened)
    return Response.json(mainChat(decodeURIComponent(opened[1] ?? "")));
  const placed = path.match(/\/bot-order\/bots\/([^/]+)$/);
  if (method === "PUT" && placed) {
    order = applyPlace(
      order,
      decodeURIComponent(placed[1] ?? ""),
      body as PlaceBotInOrderRequest,
    );
    return Response.json(order);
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

/** The Bots tab, pressed once: its panel, full screen, with the list's own controls in its head. */
export function PhoneBotsTab() {
  const openPhoneList = useOpenPhoneList();
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    openPhoneList("bots", {
      phoneFooter: <PhoneTabBar current="bots" onTab={() => {}} />,
    });
  }, [openPhoneList]);
  return null;
}

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} context={{ queryClient }} />
    </QueryClientProvider>,
  );
