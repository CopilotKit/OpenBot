import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { BrowserWaitCard } from "@/components/computer/help-request-card";
import { ComputerPanelButton } from "@/components/computer/redesign-computer";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { queryClient } from "@/query-client";
import { OrganizationsServed } from "./organizations-served";

/**
 * The computer in the new design for computer-redesign-layout.test.tsx to bundle and load in a real browser: the real
 * frame (`RedesignFrame`) around a conversation page with the heading's Computer button and the Bot's request card,
 * against a stand-in server that answers the computer's routes as the server does.
 *
 * `?wheel=waiting` (the Bot asks for the person), `held` (the person holds the wheel) or `bot` (the Bot works on it).
 * The test presses what a person would to reach each scene: the button opens the panel, Terminal shows the terminal,
 * Open computer opens the screen full size.
 */
const params = new URLSearchParams(location.search);
const wheel = params.get("wheel") ?? "bot";
/**
 * `?computer=off` (not running), `in-use` (a Bot's run working on it) or left out (up and idle): the computer's
 * status as `getComputer` answers it, which every place that names its state reads.
 */
const computer = params.get("computer");
const ORG = { id: "org_acme", slug: "acme", name: "Acme" };
const ORGANIZATIONS = new OrganizationsServed([{ ...ORG, role: "owner" }], {
  canCreate: true,
});
const BOT = { id: "ops", name: "Operations", avatarSeed: "ops" };

/** A picture of a sign-in page, drawn here, as the Bot's screen would show one. */
function screen(): string {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 800;
  const draw = canvas.getContext("2d");
  if (!draw) return "";
  draw.fillStyle = "#f4f5f7";
  draw.fillRect(0, 0, 1280, 800);
  draw.fillStyle = "#ffffff";
  draw.fillRect(440, 180, 400, 360);
  draw.fillStyle = "#1f6feb";
  draw.fillRect(480, 440, 320, 48);
  draw.fillStyle = "#d0d3d9";
  draw.fillRect(480, 260, 320, 40);
  draw.fillRect(480, 330, 320, 40);
  return canvas.toDataURL("image/png").split(",")[1] ?? "";
}
const SCREEN = screen();

const REQUEST = {
  id: "request-1",
  status: wheel === "held" ? "taken" : "waiting",
  toolCallId: "call-1",
  reason: "Sign in to Folio with your company account.",
  source: "model",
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
  const listed = ORGANIZATIONS.answer(input, init);
  if (listed) return Response.json(listed);
  if (path.endsWith("/deployment"))
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      botComputers: true,
      redesign: true,
      personalOrder: true,
    });
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  if (path.endsWith("/people/me"))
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
  if (method === "GET" && path.endsWith(`/bots/${BOT.id}`))
    return Response.json({ bot: { ...BOT, computer: "bot" } });
  if (method === "GET" && path.endsWith("/bots"))
    return Response.json({ bots: [], nextCursor: null });
  if (method === "GET" && path.endsWith("/bot-order"))
    return Response.json({ entries: [] });
  if (method === "GET" && path.endsWith("/conversations"))
    return Response.json({ conversations: [], nextCursor: null });
  // The Bot's browser: one tab, on the sign-in page; the bar and Record are live for the person holding the wheel.
  if (path.endsWith(`/computers/${BOT.id}/browser`))
    return Response.json({
      open: true,
      tabs: [
        {
          id: "tab-1",
          url: "https://folio.example/sign-in",
          title: "Folio",
          active: true,
        },
      ],
      mine: wheel === "held",
      recordingIsMine: false,
    });
  if (path.endsWith(`/computers/${BOT.id}`))
    return Response.json(
      computer === "off"
        ? { botId: BOT.id, state: "absent" }
        : computer === "in-use"
          ? {
              botId: BOT.id,
              state: "ready",
              activity: {
                state: "working",
                since: "2026-12-31T00:00:00.000Z",
                conversation: null,
              },
            }
          : { botId: BOT.id, state: "ready" },
    );
  if (path.endsWith("/screenshot"))
    return Response.json({
      base64: SCREEN,
      width: 1280,
      height: 800,
      capturedAt: "2026-12-31T00:00:00.000Z",
      url: "https://folio.example/sign-in",
    });
  if (path.endsWith("/control"))
    return Response.json({
      holder: wheel === "held" ? "human" : "bot",
      since: "2026-12-31T00:00:00.000Z",
      requested: wheel === "waiting",
      transitioning: false,
      resumeSnapshotRequired: false,
      recoveryRequired: false,
      ...(wheel === "bot" ? {} : { request: REQUEST }),
    });
  if (path.endsWith("/activity"))
    return Response.json({ items: [], nextCursor: null });
  return problem(404, "NOT_FOUND");
}

/** No socket: nothing here answers one, so the screen shows its latest picture. */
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

/** A conversation with Operations: its heading's Computer button, and the Bot's request in the transcript. */
function Conversation() {
  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-14 items-center justify-end gap-2 px-5">
        <ComputerPanelButton botId={BOT.id} name={BOT.name} />
      </div>
      <div className="mx-auto w-full max-w-[896px] px-6">
        {wheel === "bot" ? null : (
          <BrowserWaitCard
            botId={BOT.id}
            reason={REQUEST.reason}
            toolCallId={REQUEST.toolCallId}
          />
        )}
      </div>
    </main>
  );
}

const frameRoot = createRootRoute({ component: RedesignFrame });
const frameRouter = createRouter({
  routeTree: frameRoot.addChildren([
    createRoute({
      getParentRoute: () => frameRoot,
      path: "/",
      component: Conversation,
    }),
    createRoute({
      getParentRoute: () => frameRoot,
      path: "/bots/$agentId/computer",
      component: () => null,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={frameRouter as never} />
    </QueryClientProvider>,
  );
