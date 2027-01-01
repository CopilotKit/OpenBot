import type { BrowserApiState } from "@openbot/shared/openbot-browser";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import type {
  ChiefOfStaffState,
  Memory,
  Skill,
} from "@/lib/api/generated/model";
import { queryClient } from "@/query-client";
import { router } from "@/router";

/**
 * The whole app as main.tsx mounts it, on the real route tree, with the new design on, for
 * every-bot-pages-browser.test.tsx to load in a real browser. The server is a stand-in for a
 * company's own OpenBot, the team edition (Learning offered, a browser it can run), with Tyler signed
 * in. It answers what Every Bot's Memory and Skills read in the server's own shapes; anything else is
 * the API's plain not found, its path kept in `window.unanswered`.
 *
 * Two Bots, and OpenBot's own Chief of Staff, which no list shows. Research holds two facts of its own that count (on, confirmed) and two that don't (one
 * waiting for Tyler to confirm, one paused); Inbox helper holds one. Research has two skills (the
 * organization's and Tyler's), Inbox helper one.
 */
const ORGANIZATION = "/api/v2/organizations/default";
const unanswered: string[] = [];
(window as unknown as { unanswered: string[] }).unanswered = unanswered;

const BOTS = [
  {
    id: "research",
    name: "Research",
    title: "Research",
    roleDescription: "",
    avatarSeed: "research",
    finish: "ruby",
    hidden: false,
    pinned: false,
    mine: true,
  },
  {
    id: "inbox",
    name: "Inbox helper",
    title: "Inbox helper",
    roleDescription: "",
    avatarSeed: "inbox",
    finish: "sky",
    hidden: false,
    pinned: false,
    mine: true,
  },
  // OpenBot's own Chief of Staff, whose work is in the Inbox: no list of the new design shows it.
  {
    id: "cos",
    name: "Chief of Staff",
    title: "Chief of Staff",
    roleDescription: "",
    avatarSeed: "cos",
    finish: "ink",
    hidden: false,
    pinned: false,
    mine: true,
  },
];

const AT = "2026-12-30T09:00:00.000Z";

const CHIEF_OF_STAFF: ChiefOfStaffState = {
  chiefOfStaff: {
    botId: "cos",
    name: "Chief of Staff",
    conversationId: "conv_cos",
    checkInId: "chk_cos",
    createdAt: AT,
    lastRun: null,
    nextSweepAt: null,
    covered: 2,
    builtIn: true,
  },
  off: null,
};
function fact(
  id: string,
  content: string,
  formedByBotId: string | null,
  more: Partial<Pick<Memory, "enabled" | "reviewState">> = {},
): Memory {
  return {
    id,
    content,
    provenance: formedByBotId ? "Research" : "You",
    sourceId: null,
    enabled: more.enabled ?? true,
    reviewState: more.reviewState ?? "confirmed",
    formedBy: formedByBotId ? "bot" : "person",
    formedByBotId,
    sourceApp: null,
    sourceLink: null,
    observedAt: null,
    createdAt: AT,
    updatedAt: AT,
  };
}
const MEMORIES: Memory[] = [
  fact("m1", "Prefers short answers.", null),
  fact("m2", "Tracks the Q1 launch.", "research"),
  fact("m3", "Reads the weekly metrics on Monday.", "research"),
  fact("m4", "Might move to Lisbon.", "research", {
    reviewState: "unreviewed",
  }),
  fact("m5", "Used to lead sales.", "research", { enabled: false }),
  fact("m6", "Answers email before noon.", "inbox"),
];

function skill(
  slug: string,
  title: string,
  ownerId: string | null,
  botIds: string[],
): Skill {
  return {
    slug,
    title,
    summary: "",
    instructions: "Do it well.",
    tools: [],
    ownerId,
    botIds,
    usableOnYourBots: ownerId !== null,
    switchedOffOn: [],
    files: [],
    importedFrom: null,
  };
}
const SKILLS: Skill[] = [
  skill("weekly-report", "Weekly report", null, ["research"]),
  skill("triage", "Triage", "tyler", ["research", "inbox"]),
  skill("draft", "Draft a reply", "tyler", []),
];

const BROWSER: BrowserApiState = {
  open: false,
  tabs: [],
  available: true,
  shows: "screen",
  computerId: "tyler-browser",
};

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
  if (path === `${ORGANIZATION}/deployment`)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      hostedSignIn: false,
      redesign: true,
      learning: true,
    });
  if (path === `${ORGANIZATION}/people/me`)
    return Response.json({
      person: {
        id: "tyler",
        email: "tyler@example.com",
        name: "Tyler Reed",
        needsName: false,
        image: null,
        role: "member",
        onboarding: { completedAt: "2026-11-01T00:00:00.000Z", step: 0 },
      },
      openbotVersion: "v1.2.14",
    });
  if (method === "GET" && path === `${ORGANIZATION}/bots`)
    return Response.json({
      bots: url.searchParams.get("hidden") === "true" ? [] : BOTS,
      nextCursor: null,
    });
  if (method === "GET" && path === `${ORGANIZATION}/conversations`)
    return Response.json({ conversations: [], nextCursor: null });
  if (method === "GET" && path === `${ORGANIZATION}/people/me/memories`) {
    const search = url.searchParams.get("search")?.toLowerCase();
    return Response.json({
      memories: search
        ? MEMORIES.filter((memory) =>
            memory.content.toLowerCase().includes(search),
          )
        : MEMORIES,
      nextCursor: null,
    });
  }
  if (method === "GET" && path === `${ORGANIZATION}/skills`)
    return Response.json({ skills: SKILLS, nextCursor: null });
  if (method === "GET" && path === `${ORGANIZATION}/people/me/browser`)
    return Response.json(BROWSER);
  if (method === "GET" && path === `${ORGANIZATION}/people/me/chief-of-staff`)
    return Response.json(CHIEF_OF_STAFF);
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
