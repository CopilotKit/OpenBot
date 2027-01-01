import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { queryClient } from "@/query-client";
import { router } from "@/router";
import { OrganizationsServed } from "./organizations-served";

/**
 * The new design's frame for redesign-shell.test.tsx to bundle and load in a real browser.
 *
 * `?frame=app` mounts the whole app as main.tsx does, on the real route tree, against a stand-in
 * server whose deployment offers the new design (`redesign`, `personalOrder`), or doesn't with
 * `&redesign=0`: the switch. Any other address mounts the real frame (`RedesignFrame`) around a page
 * with two buttons that open side panels, one from inside the other, so the panel, its Back and
 * the rails toggle can be measured without a screen that opens a panel yet.
 */
const params = new URLSearchParams(location.search);
const redesign = params.get("redesign") !== "0";
const ORG = { id: "org_acme", slug: "acme", name: "Acme" };
const ORGANIZATIONS = new OrganizationsServed([{ ...ORG, role: "owner" }], {
  canCreate: true,
});

/**
 * With `frame=app`: one Bot, its main chat, a subthread of it and a chat it shares with a second
 * Bot, under long names, so each page's head is drawn as the app draws it (redesign-heads-browser).
 */
const BOT = {
  ...getGetBotResponseMock().bot,
  id: "ledger",
  name: "Ledger",
  avatarSeed: "ledger",
  finish: null,
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  visibility: "private" as const,
};
const HELPER = { ...BOT, id: "scout", name: "Scout", avatarSeed: "scout" };
const chat = (
  id: string,
  name: string,
  more: Record<string, unknown> = {},
) => ({
  id,
  name,
  botIds: [BOT.id],
  threadId: `thread-${id}`,
  active: true,
  lastMessageAt: "2026-12-30T10:00:00.000Z",
  lastMessage: null,
  work: [],
  ...more,
});
const CONVERSATIONS = [
  chat("main-ledger", "Ledger", { main: true }),
  chat("sub-speed", "Stock AG-UI speed test against the reference harness", {
    originConversationId: "main-ledger",
  }),
  chat("group-parity", "Parity test G with Scout and Ledger together", {
    botIds: [BOT.id, HELPER.id],
  }),
];
const unanswered: string[] = [];
(window as unknown as { unanswered: string[] }).unanswered = unanswered;
// What the app reported as its own errors, for a test to say why a page never drew.
(window as unknown as { appErrors: unknown[] }).appErrors = [];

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
  if (
    path === "/api/v2/organizations/default/deployment" ||
    path === `/api/v2/organizations/${ORG.id}/deployment`
  )
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      ...(redesign
        ? { redesign: true, personalOrder: true, mainConversations: true }
        : {}),
    });
  const conversation = CONVERSATIONS.find(
    (one) => path === `/api/v2/organizations/${ORG.id}/conversations/${one.id}`,
  );
  if (method === "GET" && conversation) return Response.json({ conversation });
  const bot = [BOT, HELPER].find(
    (one) => path === `/api/v2/organizations/${ORG.id}/bots/${one.id}`,
  );
  if (method === "GET" && bot) return Response.json({ bot });
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  if (path === `/api/v2/organizations/${ORG.id}/people/me`)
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
  if (method === "GET" && path === `/api/v2/organizations/${ORG.id}/bots`)
    return Response.json({ bots: [BOT, HELPER], nextCursor: null });
  if (method === "GET" && path === `/api/v2/organizations/${ORG.id}/bot-order`)
    return Response.json({ entries: [] });
  if (
    method === "GET" &&
    path === `/api/v2/organizations/${ORG.id}/conversations`
  )
    return Response.json({ conversations: CONVERSATIONS, nextCursor: null });
  if (
    method === "POST" &&
    path === `/api/v2/organizations/${ORG.id}/app-errors`
  )
    (window as unknown as { appErrors: unknown[] }).appErrors.push(
      await new Response(init?.body ?? null).text(),
    );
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

// Bot settings, and a page of it (`view`).
const place = (screen: string | null) => ({
  name: "bot-settings" as const,
  view: screen ? { screen } : null,
  chat: null,
  bot: null,
});

/** A panel's rows, as a panel lists things. */
function Rows({ names }: { names: string[] }) {
  return (
    <div>
      {names.map((name) => (
        <button
          className="side-panel-row"
          id={`row-${name}`}
          key={name}
          type="button"
        >
          {name}
        </button>
      ))}
    </div>
  );
}

function Settings() {
  const panel = useSidePanel();
  return (
    <div>
      <Rows
        names={["Setup", "Memory", "Connectors", "Computer", "Approvals"]}
      />
      <button
        className="side-panel-row"
        id="row-skills"
        onClick={() =>
          panel.open(
            place("skills"),
            "Skills",
            <Rows names={["Summarize", "Draft update"]} />,
          )
        }
        type="button"
      >
        Skills
      </button>
    </div>
  );
}

function Page() {
  const panel = useSidePanel();
  return (
    <main className="p-16">
      <button
        id="open-panel"
        onClick={() => panel.open(place(null), "Bot settings", <Settings />)}
        type="button"
      >
        Open settings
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
      component: Page,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      {params.get("frame") === "app" ? (
        <RouterProvider router={router} context={{ queryClient }} />
      ) : (
        <RouterProvider router={frameRouter as never} />
      )}
    </QueryClientProvider>,
  );
