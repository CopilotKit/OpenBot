import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { SKINS } from "@/skins/registry";
import { ME_PATH, meBody } from "./accounts-api";
import {
  answerBotsList,
  botOperationPath,
  lifecycleOf,
  lifecycleResponse,
  pauseResponse,
  type SentRequest,
  sentRequest,
} from "./bots-api";
import { conversationOf, conversationPath } from "./conversations-api";
import { panelViewsLoaded } from "./panel-views";
import { settleReactWork } from "./settle-react-work";

/*
 * OPENDOTS IN THE NEW DESIGN: the new design's frame with its rails shown, and OpenDots' top bar over
 * the page. These draw the registered variant's bar inside the new design's own shell state and side
 * panel, on the real router and query client, against a fake of OpenBot's API that answers in the
 * shapes the real endpoints return: the breadcrumb names the Bot and the subthread, Pause reaches the
 * Bot's own pause, every button goes where OpenDots' rail went, the computer opens in the new design's
 * side panel, a Bot's empty chat shows the coworker persona, and nothing opens a connection.
 */

beforeAll(() => {
  // A desktop window: the bar's buttons are on the bar, not in its menu.
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
});

const originalFetch = global.fetch;
const originalSocket = globalThis.WebSocket;
const originalEventSource = globalThis.EventSource;
/** Every live connection anything tried to open. */
let opened: string[] = [];

afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
  globalThis.WebSocket = originalSocket;
  globalThis.EventSource = originalEventSource;
});

afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const now = "2026-12-31T10:00:00.000Z";
const LEDGER = { id: "ledger", name: "Ledger", avatarSeed: "ledger" };
const SCOUT = { id: "scout", name: "Scout", avatarSeed: "scout" };

const MAIN = {
  id: "main-ledger",
  name: "Ledger",
  agentIds: [LEDGER.id],
  threadId: "t-main",
  active: true,
  lastMessageAt: null,
  createdAt: now,
  main: true,
};
const SUBTHREAD = {
  id: "sub-pricing",
  name: "Ledger",
  agentIds: [LEDGER.id, SCOUT.id],
  threadId: "t-sub",
  active: true,
  lastMessageAt: now,
  lastMessage: "Drafted the page.",
  summary: "Pricing page draft",
  createdAt: now,
  originConversationId: MAIN.id,
};

function serve(writes: SentRequest[] = []) {
  opened = [];
  globalThis.WebSocket = class {
    constructor(url: string) {
      opened.push(`socket ${url}`);
    }
    close() {}
    send() {}
  } as unknown as typeof WebSocket;
  globalThis.EventSource = class {
    constructor(url: string) {
      opened.push(`events ${url}`);
    }
    close() {}
  } as unknown as typeof EventSource;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = sentRequest(input, init);
    const bots = answerBotsList(input, init, { visible: [LEDGER, SCOUT] });
    if (bots) return bots;
    if (sent.path === ME_PATH)
      return Response.json(
        meBody({
          user: {
            id: "u-1",
            name: "Maya Chen",
            email: "maya@example.com",
            role: "admin",
            onboarding: null,
          },
        }),
      );
    for (const chat of [MAIN, SUBTHREAD])
      if (sent.path === conversationPath(chat.id))
        return Response.json({ conversation: conversationOf(chat) });
    if (sent.path === botOperationPath(LEDGER.id, "lifecycle"))
      return lifecycleResponse(lifecycleOf(LEDGER.id));
    if (sent.path === botOperationPath(LEDGER.id, "pause")) {
      writes.push(sent);
      return pauseResponse(
        lifecycleOf(LEDGER.id, { paused: true, pausedAt: now }),
      );
    }
    return Response.json({ error: "not served" }, { status: 404 });
  }) as typeof fetch;
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    true,
  );
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: true,
  } satisfies DeploymentCapabilities);
  return writes;
}

/**
 * OpenDots' bar over a page, in the new design's shell state and side panel, starting at `path`.
 * Resolves once the panel views the frame warms have loaded (./panel-views.ts).
 */
async function draw(path: string) {
  const Top = SKINS.opendots.variant?.Top;
  if (!Top) throw new Error("OpenDots has no bar in the new design");
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <div className="shell-main">
            <Top />
            <Outlet />
          </div>
          <SidePanelHost />
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const page = (routePath: string, heading: string) =>
    createRoute({
      path: routePath,
      getParentRoute: () => root,
      component: () => <h1>{heading}</h1>,
    });
  const router = createRouter({
    routeTree: root.addChildren([
      page("/", "Home"),
      page("/channel/$channelId", "A conversation"),
      page("/channel/new", "New conversation"),
      page("/s/$screen", "A screen of the skin's"),
      page("/bots", "Bots"),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await panelViewsLoaded();
  return { view, router };
}

test("OpenDots keeps the new design's rails: its Bot rail and subthread list are the dot rail and the Dots sidebar", () => {
  expect(SKINS.opendots.variant?.rails).toBe("shown");
});

test("on a subthread the breadcrumb names its Bot and its title, and Pause pauses that Bot", async () => {
  const writes = serve();
  const { view } = await draw(`/channel/${SUBTHREAD.id}`);
  const crumbs = await view.findByRole("navigation", { name: "Breadcrumb" });
  await waitFor(() =>
    expect(within(crumbs).getByTestId("opendots-crumb").textContent).toBe(
      "Ledger",
    ),
  );
  expect(within(crumbs).getByTestId("opendots-crumb-detail").textContent).toBe(
    "Pricing page draft",
  );
  fireEvent.click(await view.findByRole("button", { name: "Pause Ledger" }));
  await waitFor(() =>
    expect(writes.map((write) => write.path)).toContain(
      botOperationPath(LEDGER.id, "pause"),
    ),
  );
  expect(opened).toEqual([]);
});

test("a Bot's empty main chat is named by the Bot alone and shows the coworker persona", async () => {
  serve();
  const { view } = await draw(`/channel/${MAIN.id}`);
  const crumbs = await view.findByRole("navigation", { name: "Breadcrumb" });
  await waitFor(() =>
    expect(within(crumbs).getByTestId("opendots-crumb").textContent).toBe(
      "Ledger",
    ),
  );
  expect(within(crumbs).queryByTestId("opendots-crumb-detail")).toBeNull();
  expect(
    await view.findByRole("heading", { level: 2, name: "Ledger" }),
  ).toBeTruthy();
  expect(
    view.getByRole("link", { name: /Edit Bot/ }).getAttribute("href"),
  ).toBe("/bots/ledger");
  expect(opened).toEqual([]);
});

test("the bar carries what OpenDots' rail had and the new rail doesn't, each going where it went", async () => {
  serve();
  const { view, router } = await draw(`/channel/${SUBTHREAD.id}`);
  const newChat = await view.findByRole("link", { name: "New chat" });
  await waitFor(() =>
    expect(newChat.getAttribute("href")).toBe("/channel/new?agent=ledger"),
  );
  expect(view.getByRole("button", { name: "Command palette" })).toBeTruthy();
  const memories = await view.findByRole("link", { name: "Memories" });
  expect(memories.getAttribute("href")).toBe("/s/memories");
  const routines = view.getByRole("link", { name: "Routines" });
  expect(routines.getAttribute("href")).toBe("/s/routines");
  fireEvent.click(routines);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/s/routines"),
  );
  await waitFor(() =>
    expect(view.getByTestId("opendots-crumb").textContent).toBe("Routines"),
  );

  // The menu: OpenBot's destinations the new rail doesn't carry, the desktop app and the logs.
  fireEvent.click(view.getByRole("button", { name: "More" }));
  const menu = await view.findByRole("menu");
  const places = within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.getAttribute("href"))
    .filter(Boolean);
  expect(places).toContain("/bots");
  expect(places).toContain("/admin");
  // Settings, Inbox and the account are the new rail's; Routines and Memories are the bar's own.
  expect(places).not.toContain("/settings");
  expect(places).not.toContain("/routines");
  expect(places).not.toContain("/memory");
  expect(opened).toEqual([]);
});

test("the computer toggle opens the Bot's computer in the new design's side panel, and closes it", async () => {
  serve();
  const { view } = await draw(`/channel/${SUBTHREAD.id}`);
  await waitFor(() =>
    expect(view.getByTestId("opendots-crumb").textContent).toBe("Ledger"),
  );
  const show = view.getByRole("button", { name: "Open computer" });
  expect(show.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(show);
  const hide = await view.findByRole("button", { name: "Close computer" });
  expect(hide.getAttribute("aria-expanded")).toBe("true");
  expect(hide.getAttribute("aria-controls")).toBe("side-panel");
  // The new design's own head buttons for that Bot's computer.
  expect(
    await view.findByRole("button", { name: "Computer settings" }),
  ).toBeTruthy();
  fireEvent.click(hide);
  await waitFor(() =>
    expect(
      view
        .getByRole("button", { name: "Open computer" })
        .getAttribute("aria-expanded"),
    ).toBe("false"),
  );
});
