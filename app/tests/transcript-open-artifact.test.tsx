import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ArtifactSummary } from "@/lib/api/generated/model";
import { OPENBOT_UI } from "@/lib/copilot/a2ui";
import { redesignQueryOptions } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * OPEN ARTIFACT UNDER A DRAWN ANSWER IN THE CONVERSATION, as the canvas offers it for the same
 * drawing (prototype `canvas()`'s after-list): the real transcript, with a drawing the Bot made under
 * a surface id, and the API's answers.
 * - Until an artifact was made from that drawing, its row says Make this an artifact, which sends the
 *   person's ask; the server was asked for that very drawing.
 * - Once one was, the row says Open artifact, which opens it (the `artifact` search the viewer opens on).
 * - An artifact made from another drawing never flips it.
 * - A server that doesn't keep drawings is never asked, and Make stays.
 */

const CHAT = "chat-drawn";
const SURFACE = "q3-revenue";
const LIST = "/api/v2/organizations/default/artifacts";
const MADE = "a8Kd2mQx7RwT3nVb9LpZs1";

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
afterEach(async () => {
  cleanup();
  await settleReactWork();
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
    title: "Q3 revenue",
    kind: "dashboard",
    visibility: "private",
    owner: { id: "person-1", name: "Dana Reyes" },
    source: {
      conversationId: CHAT,
      turnId: "run-1",
      messageId: "drawn",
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
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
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
      if (url.pathname.endsWith("/info"))
        return Response.json({
          version: "fixture",
          agents: {},
          mode: "sse",
          telemetryDisabled: true,
        });
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

/** The person's ask, and the chart the Bot drew under `SURFACE` in answer. */
const conversation: Message[] = [
  { id: "ask", role: "user", content: "Chart Q3 revenue." },
  {
    id: "drawn",
    role: "activity",
    activityType: "generative-ui-surface",
    content: {
      surfaceId: SURFACE,
      target: "chat",
      catalogId: OPENBOT_UI.id,
      status: "ready",
      operations: [
        {
          version: "1.0",
          createSurface: { surfaceId: SURFACE, catalogId: OPENBOT_UI.id },
        },
        {
          version: "1.0",
          updateComponents: {
            surfaceId: SURFACE,
            components: [
              {
                id: "root",
                component: "Card",
                title: "Q3 revenue",
                child: "n",
              },
              { id: "n", component: "Text", text: "$1.2M" },
            ],
          },
        },
      ],
    },
  } as Message,
];

/**
 * An interface the Bot wrote (`generateSandboxedUi`): its call, and the activity the runtime draws it
 * as, under the call's id and `-activity`, as the conversation keeps it.
 */
const PAGE_CALL = "call-launch-page";
const webPage: Message[] = [
  { id: "ask", role: "user", content: "Lay out the launch plan." },
  {
    id: "page-reply",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: PAGE_CALL,
        type: "function",
        function: {
          name: "generateSandboxedUi",
          arguments: JSON.stringify({ html: "<h1>Launch plan</h1>" }),
        },
      },
    ],
  },
  {
    id: "page-result",
    role: "tool",
    toolCallId: PAGE_CALL,
    content: "The interface is on screen for the person.",
  },
  {
    id: `${PAGE_CALL}-activity`,
    role: "activity",
    activityType: "open-generative-ui",
    content: {
      generating: false,
      htmlComplete: true,
      html: ["<main><h1>Launch plan</h1><p>Week one.</p></main>"],
    },
  } as Message,
];

/** A gallery card the Bot showed, under its call's id, as the app answers it once it is on screen. */
const CARD_CALL = "call-q3-figures";
const galleryCard: Message[] = [
  { id: "ask", role: "user", content: "Show the Q3 figures." },
  {
    id: "card-reply",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: CARD_CALL,
        type: "function",
        function: {
          name: "showMetrics",
          arguments: JSON.stringify({
            title: "Q3 figures",
            metrics: [{ label: "Revenue", value: "$1.2M" }],
          }),
        },
      },
    ],
  },
  {
    id: "card-result",
    role: "tool",
    toolCallId: CARD_CALL,
    content: "The figures are now on screen for the person.",
  },
];

function draw(messages: Message[] = conversation) {
  queryClient.setQueryData(redesignQueryOptions().queryKey, true);
  const root = createRootRoute({
    component: () => (
      <TooltipProvider>
        <ChatTranscript
          conversationId={CHAT}
          messages={messages}
          onMakeArtifact={(ask) => sent.push(ask)}
          threadId="thread-drawn"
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
      <CopilotKitProvider
        enableInspector={false}
        runtimeUrl="http://localhost/api/copilotkit"
      >
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return { view, router };
}

test("a drawn answer's row says Make until its drawing is made into an artifact, asking for that drawing", async () => {
  serve();
  const { view } = draw();
  const make = await view.findByRole("button", {
    name: "Make this an artifact",
  });
  await waitFor(() => expect(asked.length).toBe(1));
  expect(asked[0]?.get("conversationId")).toBe(CHAT);
  expect(asked[0]?.get("surfaceId")).toBe(SURFACE);
  await settleReactWork();
  expect(view.queryByRole("button", { name: "Open artifact" })).toBeNull();
  fireEvent.click(make);
  expect(sent).toEqual(["Make “Q3 revenue” an artifact."]);
});

test("once an artifact was made from the drawing, its row says Open artifact, which opens it", async () => {
  made = [artifact(MADE, SURFACE)];
  serve();
  const { view, router } = draw();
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
  expect(sent).toEqual([]);
});

test("an artifact made from another drawing never flips the row", async () => {
  made = [artifact(MADE, "another-drawing"), artifact("other", null)];
  serve();
  const { view } = draw();
  await view.findByRole("button", { name: "Make this an artifact" });
  await waitFor(() => expect(asked.length).toBe(1));
  await settleReactWork();
  expect(view.queryByRole("button", { name: "Open artifact" })).toBeNull();
});

/*
 * An interface the Bot wrote and a gallery card it showed have no surface id: each is drawn under the
 * id of the call that drew it, which the Bot names as artifact_create's `drawing` and the conversation
 * keeps, so the row finds its artifact again on any reload.
 */
for (const [kind, messages, drawing] of [
  ["an interface the Bot wrote", webPage, PAGE_CALL],
  ["a gallery card", galleryCard, CARD_CALL],
] as const)
  test(`${kind}: Make until made, asking for the call that drew it; then Open artifact; another drawing's artifact never flips it`, async () => {
    serve();
    const first = draw(messages);
    const make = await first.view.findByRole("button", {
      name: "Make this an artifact",
    });
    await waitFor(() => expect(asked.length).toBe(1));
    expect(asked[0]?.get("conversationId")).toBe(CHAT);
    expect(asked[0]?.get("surfaceId")).toBe(drawing);
    fireEvent.click(make);
    expect(sent).toHaveLength(1);
    cleanup();
    queryClient.clear();

    // Made from another drawing: Make stays.
    made = [artifact("other", "another-drawing")];
    asked = [];
    const other = draw(messages);
    await other.view.findByRole("button", { name: "Make this an artifact" });
    await waitFor(() => expect(asked.length).toBe(1));
    await settleReactWork();
    expect(
      other.view.queryByRole("button", { name: "Open artifact" }),
    ).toBeNull();
    cleanup();
    queryClient.clear();

    // Made from this one: Open artifact, which opens it.
    made = [artifact(MADE, drawing)];
    const again = draw(messages);
    fireEvent.click(
      await again.view.findByRole("button", { name: "Open artifact" }),
    );
    await waitFor(() =>
      expect(
        (again.router.state.location.search as Record<string, unknown>)
          .artifact,
      ).toBe(MADE),
    );
    expect(sent).toHaveLength(1);
  });

test("a server that doesn't keep drawings is never asked, and the row keeps Make", async () => {
  keepsDrawings = false;
  made = [artifact(MADE, SURFACE)];
  serve();
  const { view } = draw();
  await view.findByRole("button", { name: "Make this an artifact" });
  await settleReactWork();
  expect(asked).toEqual([]);
  expect(view.queryByRole("button", { name: "Open artifact" })).toBeNull();
});
