import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import { queryClient } from "@/query-client";
import { router } from "@/router";
import { OrganizationsServed } from "./organizations-served";

/**
 * The whole app as main.tsx mounts it, on the real route tree, for
 * new-conversation-bot-default-browser.test.tsx to bundle and load in a real browser. The server is
 * a stand-in for a person with one Bot whose default model (GPT-6.1 Terra at High) is not the
 * catalogue's (GPT-5.5). Anything else is the API's plain not found, and its path is kept in
 * `window.unanswered` for the test to print.
 */
const ACME = { id: "org_acme", slug: "acme", name: "Acme" };
const ORGANIZATIONS = new OrganizationsServed([{ ...ACME, role: "owner" }], {
  canCreate: true,
});
const ORG = `/api/v2/organizations/${ACME.id}`;
const unanswered: string[] = [];
(window as unknown as { unanswered: string[] }).unanswered = unanswered;
// The full list of models and efforts, as the person who reported it had.
window.localStorage.setItem(PICKER_MODE_STORAGE_KEY, "all");

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ status, code, title: code }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

const BOT = {
  id: "sales",
  name: "Sales Assistant",
  title: "Helps with the pipeline",
  roleDescription: "Helps with the pipeline",
  avatarSeed: "sales",
  visibility: "private",
  hidden: false,
  pinned: false,
  systemOwned: false,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  instructions: "",
  canManage: true,
  mine: true,
  assignedToMe: false,
  lastConversationAt: null,
  builtIn: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  isolationActive: false,
  isolationOffReason: null,
  defaultModel: { model: "gpt-6.1-terra", effort: "high", source: "openai" },
};

const CATALOGUE = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-5.5",
  choosable: true,
  listed: true,
  models: [
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
    },
    {
      id: "gpt-5.5",
      label: "GPT-5.5",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
      defaultEffort: "low",
    },
  ],
};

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
  if (path === "/api/v2/organizations/default/deployment")
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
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
      openbotVersion: "main-20261210-1",
    });
  if (method === "GET" && path === `${ORG}/model-catalogue`)
    return Response.json(CATALOGUE);
  if (method === "GET" && path === `${ORG}/bots`)
    return Response.json({ bots: [BOT], nextCursor: null });
  if (method === "GET" && path === `${ORG}/bots/${BOT.id}`)
    return Response.json({ bot: BOT });
  if (method === "GET" && path === `${ORG}/bots/${BOT.id}/delegation`)
    return Response.json({
      botId: BOT.id,
      mode: "self",
      model: null,
      effort: null,
      instructions: "",
      agents: [],
      canManage: true,
    });
  if (method === "GET" && path === `${ORG}/conversations`)
    return Response.json({ conversations: [], nextCursor: null });
  if (method === "GET" && path === `${ORG}/members`)
    return Response.json({ members: [], nextCursor: null });
  if (method === "GET" && path === `${ORG}/people/me/bot-attention`)
    return Response.json({ attention: [], lastPingId: null, nextCursor: null });
  if (method === "GET" && path === `${ORG}/skills`)
    return Response.json({ skills: [], nextCursor: null });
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

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} context={{ queryClient }} />
    </QueryClientProvider>,
  );
