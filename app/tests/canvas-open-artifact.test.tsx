import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { ARTIFACT_CREATE_TOOL } from "@openbot/shared/artifacts/tools";
import { ArtifactToolCard } from "@/components/artifacts/artifact-tool-cards";
import { CanvasAfterRows } from "@/components/channels/canvas-side-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ArtifactSummary } from "@/lib/api/generated/model";
import { artifactToolView } from "@/lib/artifacts/tool-view";
import { useArtifactAsks } from "@/lib/channels/artifact-asks";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * THE CANVAS'S OPEN ARTIFACT (prototype `canvas()`'s after-list: "Open artifact" for a drawing made
 * into one, "Make this an artifact" until then), through the real rows, the real artifact card a
 * Bot's create draws, and the API's answers:
 * - a drawing nobody made into an artifact offers Make, which sends the person's ask;
 * - a Bot's artifact_create that names the drawing draws its card, the canvas asks the server again,
 *   and Open artifact opens that artifact (the `artifact` search the viewer opens on);
 * - a server that doesn't keep drawings is never asked, and Make stays;
 * - an artifact the server lists that isn't this drawing's never turns Make into Open.
 */

const CHAT = "chat-canvas";
const SURFACE = "q3-revenue-by-region";
const LIST = "/api/v2/organizations/default/artifacts";
const MADE = "q7JvXh2cR0aW9mBkTn4sLe";

let keepsDrawings = true;
let made: ArtifactSummary[] = [];
let asked: URLSearchParams[] = [];
let sent: string[] = [];
const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  keepsDrawings = true;
  made = [];
  asked = [];
  sent = [];
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function artifact(id: string, surfaceId: string | null): ArtifactSummary {
  return {
    id,
    title: "Q3 revenue by region",
    kind: "dashboard",
    visibility: "private",
    owner: { id: "person-1", name: "Dana Reyes" },
    source: {
      conversationId: CHAT,
      turnId: "run-1",
      messageId: "message-1",
      surfaceId,
    },
    pinned: false,
    canEdit: true,
    canDelete: true,
    canShare: true,
    createdAt: "2026-12-31T10:00:00.000Z",
    updatedAt: "2026-12-31T10:00:00.000Z",
  };
}

function serve() {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    if (url.pathname === "/api/v2/organizations/default/deployment")
      return Response.json(
        keepsDrawings ? { artifactsFromDrawings: true } : {},
      );
    if (url.pathname === LIST) {
      asked.push(url.searchParams);
      return Response.json({ artifacts: made, nextCursor: null });
    }
    if (url.pathname === `${LIST}/${MADE}`)
      return Response.json({
        artifact: { ...artifact(MADE, SURFACE), currentVersion: 1 },
      });
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
}

/** The conversation on screen, which takes the canvas's ask as the person's message. */
function Conversation() {
  useArtifactAsks(CHAT, (ask) => sent.push(ask));
  return null;
}

function draw(card?: Parameters<typeof ArtifactToolCard>[0]["view"]) {
  const root = createRootRoute({
    component: () => (
      <TooltipProvider>
        <Conversation />
        {card ? <ArtifactToolCard view={card} /> : null}
        <CanvasAfterRows
          chat={CHAT}
          drawing={{
            surfaceId: SURFACE,
            title: "Q3 revenue by region",
            streaming: false,
          }}
        />
      </TooltipProvider>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

/** What a Bot's artifact_create answers when it names the drawing it made the artifact from. */
const CREATED = JSON.stringify({
  ok: true,
  artifact: {
    id: MADE,
    title: "Q3 revenue by region",
    kind: "dashboard",
    version: 1,
    url: `http://localhost/artifacts/${MADE}`,
    visibility: "private",
  },
  madeFrom: { conversationId: CHAT, surfaceId: SURFACE },
});

test("a drawing not yet made into an artifact offers Make, which sends the person's ask", async () => {
  serve();
  const { view } = draw();
  const make = await view.findByRole("button", {
    name: "Make this an artifact",
  });
  await waitFor(() => expect(asked.length).toBe(1));
  expect(asked[0]?.get("conversationId")).toBe(CHAT);
  expect(asked[0]?.get("surfaceId")).toBe(SURFACE);
  expect(view.queryByRole("button", { name: "Open artifact" })).toBeNull();
  fireEvent.click(make);
  expect(sent).toEqual(["Make “Q3 revenue by region” an artifact."]);
});

test("a Bot's create that names the drawing turns Make into Open artifact, which opens it", async () => {
  serve();
  const first = draw();
  await first.view.findByRole("button", { name: "Make this an artifact" });
  await waitFor(() => expect(asked.length).toBe(1));
  first.view.unmount();

  // The Bot makes the artifact from the drawing: the server now lists it for the drawing, and its
  // card is drawn in the conversation.
  made = [artifact(MADE, SURFACE)];
  const card = artifactToolView({
    name: ARTIFACT_CREATE_TOOL,
    given: {
      kind: "dashboard",
      title: "Q3 revenue by region",
      drawing: SURFACE,
    },
    result: CREATED,
    arriving: false,
  });
  expect(card.view).toBe("card");
  const { view, router } = draw(card);
  const open = await view.findByRole("button", { name: "Open artifact" });
  expect(
    view.queryByRole("button", { name: "Make this an artifact" }),
  ).toBeNull();
  fireEvent.click(open);
  await waitFor(() =>
    expect(
      (router.state.location.search as Record<string, unknown>).artifact,
    ).toBe(MADE),
  );
});

test("a server that doesn't keep drawings is never asked, and Make stays", async () => {
  keepsDrawings = false;
  made = [artifact(MADE, SURFACE)];
  serve();
  const { view } = draw();
  await view.findByRole("button", { name: "Make this an artifact" });
  await settleReactWork();
  expect(asked).toEqual([]);
  expect(view.queryByRole("button", { name: "Open artifact" })).toBeNull();
});

test("an artifact listed that isn't this drawing's never turns Make into Open", async () => {
  // A server that lists more than it was asked for: an artifact of another drawing.
  made = [artifact(MADE, "another-drawing"), artifact("other", null)];
  serve();
  const { view } = draw();
  await view.findByRole("button", { name: "Make this an artifact" });
  await waitFor(() => expect(asked.length).toBe(1));
  await settleReactWork();
  expect(view.queryByRole("button", { name: "Open artifact" })).toBeNull();
});
