import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useEffect, useState } from "react";
import { NativeSignedOut } from "@/components/auth/native-signed-out";
import { SEARCH_HINT } from "@/components/app-sidebar/conversations-panel";
import { ShellAccountMenu } from "@/components/layout/native-shell-account";
import { ShellBackButton } from "@/components/layout/native-shell-back";
import { ShellBots } from "@/components/layout/native-shell-panels";
import { PageShell } from "@/components/layout/page-shell";
import { SidebarToggleBar } from "@/components/layout/sidebar-toggle";
import {
  NOTIFY_PROMPT_KEY,
  NotifyPrompt,
} from "@/components/notifications/notify-prompt";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { useDesktopOpenRequests } from "@/lib/desktop/open-requests";
import {
  forgetReadyForTests,
  useNativeShellRouteReports,
} from "@/lib/native-shell/route-reports";
import { forgetNativeShellForTests } from "@/lib/native-shell/shell";
import {
  forgetTabStacksForTests,
  goBackInShell,
  NAVIGATE_OK_MS,
  shellTabState,
  useTabNavigation,
} from "@/lib/native-shell/use-tab-navigation";
import {
  notificationPermission,
  refreshNotificationPermission,
} from "@/lib/notifications/permission";
import { webPushSupport } from "@/lib/web-push/browser";
import { queryClient } from "@/query-client";
import { Route as AppRoute } from "@/routes/_authed/_app";
import { Route as ConversationsRoute } from "@/routes/_authed/_app/conversations";
import { signsInNatively } from "@/routes/sign";
import { ME_PATH, meBody } from "./accounts-api";
import { DEPLOYMENT_PATH } from "./admin-settings-api";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  TASKS_PATH,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * The web app inside the phone app's native shell (lib/native-shell): the page alone, with no
 * sidebar; the Conversations page the shell's Conversations tab opens; the quiet sign-in page; and
 * what the shell is told. And outside the shell, the app as it was.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
afterAll(async () => {
  cleanup();
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
const originalSocket = globalThis.WebSocket;
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
  globalThis.WebSocket = originalSocket;
  inShell(false);
});

/** Puts the page in the shell (as its injected object says) or takes it out. */
function inShell(on: boolean) {
  const page = window as {
    __OPENBOT_NATIVE_SHELL__?: unknown;
    webkit?: unknown;
  };
  if (on)
    page.__OPENBOT_NATIVE_SHELL__ = {
      platform: "ios",
      version: "0.1",
      bridge: 1,
    };
  else delete page.__OPENBOT_NATIVE_SHELL__;
  delete page.webkit;
  forgetNativeShellForTests();
  forgetReadyForTests();
  forgetTabStacksForTests();
}

/** What the shell is told, as its iOS handler receives it. */
function listen(): unknown[] {
  const heard: unknown[] = [];
  (window as { webkit?: unknown }).webkit = {
    messageHandlers: {
      openbotShell: { postMessage: (message: unknown) => heard.push(message) },
    },
  };
  return heard;
}

let sockets = 0;
class QuietSocket {
  onopen: unknown = null;
  onclose: unknown = null;
  onmessage: unknown = null;
  onerror: unknown = null;
  constructor() {
    sockets += 1;
  }
  close() {}
  send() {}
}

const now = "2026-11-27T10:00:00.000Z";
function channel(
  id: string,
  summary: string,
  { pinned = false, unread = false } = {},
) {
  return {
    id,
    name: "Research Bot",
    agentIds: ["b-1"],
    threadId: `t-${id}`,
    active: true,
    lastMessageAt: now,
    summary,
    opening: null,
    lastMessage: summary,
    lastMessageAgentId: "b-1",
    createdAt: now,
    pinned,
    lastReadAt: unread ? "2026-11-27T09:00:00.000Z" : now,
    canRename: true,
    task: false,
    work: [],
  };
}

/** The API, answering the conversation list with `list` (a status for a failure, or never). */
function serve(list: ReturnType<typeof channel>[] | number | "never") {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://127.0.0.1:3010");
    const path = url.pathname;
    if (path === CONVERSATIONS_PATH) {
      if (list === "never") return new Promise<Response>(() => {});
      if (typeof list === "number")
        return Response.json(
          { detail: "Couldn't load your conversations." },
          { status: list },
        );
      // A search (`q`) answers the conversations whose words have it, as the server does.
      const q = url.searchParams.get("q")?.toLowerCase();
      return Response.json(
        conversationPage(
          q ? list.filter((c) => c.summary.toLowerCase().includes(q)) : list,
        ),
      );
    }
    if (path === ME_PATH)
      return Response.json(
        meBody({
          user: { id: "sam", name: "Sam Rivera", email: "sam@example.com" },
        }),
      );
    if (path === DEPLOYMENT_PATH)
      return Response.json({ edition: "team", localEvaluation: false });
    if (path === TASKS_PATH)
      return Response.json({ tasks: [], nextCursor: null });
    return Response.json({ detail: "not served" }, { status: 404 });
  }) as typeof fetch;
  sockets = 0;
  globalThis.WebSocket = QuietSocket as unknown as typeof WebSocket;
}

function Reports({ children }: { children: ReactNode }) {
  useNativeShellRouteReports();
  useDesktopOpenRequests();
  useTabNavigation();
  return children;
}

/** The app's `_authed/_app` frame around a few pages, as the real route tree nests them. */
function renderApp(path: string) {
  const AppFrame = AppRoute.options.component as () => ReactNode;
  const Conversations = ConversationsRoute.options.component as () => ReactNode;
  const rootRoute = createRootRoute({
    component: () => (
      <Reports>
        <Outlet />
      </Reports>
    ),
  });
  const appRoute = createRoute({
    id: "_app",
    getParentRoute: () => rootRoute,
    component: AppFrame,
  });
  const page = (routePath: string, body: () => ReactNode) =>
    createRoute({
      path: routePath,
      getParentRoute: () => appRoute,
      component: body,
    });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      appRoute.addChildren([
        page("/", () => (
          <>
            <SidebarToggleBar />
            {/* Beside the bar, not in it: another file stands a stub in for the bar (mock.module). */}
            <ShellAccountMenu />
            <h1>Home</h1>
          </>
        )),
        page("/bots", () => (
          <PageShell title="Bots">
            <p>The roster</p>
          </PageShell>
        )),
        page("/conversations", Conversations),
        page("/channel/$channelId", () => (
          <>
            <ShellBackButton />
            <p>A conversation</p>
          </>
        )),
        page("/channel/new", () => <p>New conversation</p>),
        page("/bot-admin/a-bot", () => (
          <PageShell
            close={{
              label: "Close",
              linkProps: { to: "/bots" },
              title: "Close",
            }}
            title="A Bot"
          >
            <p>Its settings</p>
          </PageShell>
        )),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

describe("the frame", () => {
  test("in the shell: no sidebar, no toggle and no empty band, and the one socket still opens", async () => {
    inShell(true);
    serve([]);
    const { view } = renderApp("/");
    await view.findByRole("heading", { name: "Home" });
    expect(view.container.querySelector('[data-slot="sidebar"]')).toBeNull();
    expect(
      view.container.querySelector('[data-slot="sidebar-wrapper"]'),
    ).toBeNull();
    expect(view.queryByRole("button", { name: /sidebar/i })).toBeNull();
    // The band that held the toggle is gone, not left empty.
    expect(view.container.querySelector(".h-12")).toBeNull();
    await waitFor(() => expect(sockets).toBeGreaterThan(0));
  });

  test("a skin's frame with no sidebar, outside the shell, keeps the 48px band", () => {
    inShell(false);
    // No sidebar provider, as in OpenDuet's and OpenDots' frames.
    const view = render(
      <SidebarToggleBar>
        <span>At the end</span>
      </SidebarToggleBar>,
    );
    const band = view.container.querySelector(".h-12");
    expect(band).not.toBeNull();
    expect(band?.textContent).toContain("At the end");
  });

  test("in the shell, a configuration screen keeps no bar above its title", async () => {
    inShell(true);
    serve([]);
    const { view } = renderApp("/bots");
    await view.findByRole("heading", { name: "Bots" });
    expect(view.container.querySelector(".h-14")).toBeNull();
  });

  test("in the shell, the sidebar's account menu sits at the top right, named Account", async () => {
    inShell(true);
    serve([]);
    const { view } = renderApp("/");
    await view.findByRole("heading", { name: "Home" });
    const account = view.getByRole("button", { name: "Account" });
    await userEvent
      .setup({ document: view.container.ownerDocument })
      .click(account);
    const settings = await within(document.body).findByRole("menuitem", {
      name: "Settings",
    });
    expect(settings.getAttribute("href")).toBe("/settings");
    expect(
      within(document.body).getByRole("menuitem", { name: "Sign out" }),
    ).toBeTruthy();
    // The web view doesn't take a download yet, so nothing in the menu offers one. The row lives
    // under Help, so Help is opened: closed, it would be missing for anybody.
    await userEvent
      .setup({ document: view.container.ownerDocument })
      .click(within(document.body).getByRole("menuitem", { name: "Help" }));
    const help = await waitFor(() => {
      const content = document.body.querySelector(
        '[data-slot="dropdown-menu-sub-content"]',
      );
      if (!content) throw new Error("Help has not opened");
      return content as HTMLElement;
    });
    expect(
      within(help).queryByRole("menuitem", {
        name: "Get troubleshooting logs",
      }),
    ).toBeNull();
    // Help is never empty there: Report a bug is offered in the phone app as anywhere, at a
    // thumb's height, and says which page the person was on.
    const report = within(help).getByRole("menuitem", { name: "Report a bug" });
    expect(report.getAttribute("href")).toBe("/report-a-bug?from=%2F");
    expect(report.className).toContain("py-3");
  });

  test("in the shell, the account button and its menu's rows are a thumb's size", async () => {
    inShell(true);
    serve([]);
    const { view } = renderApp("/");
    await view.findByRole("heading", { name: "Home" });
    const account = view.getByRole("button", { name: "Account" });
    // 44px square, the whole tap target iOS asks for, round a 36px avatar.
    expect(account.className).toContain("size-11");
    expect(account.querySelector(".size-9")).not.toBeNull();
    await userEvent
      .setup({ document: view.container.ownerDocument })
      .click(account);
    const settings = await within(document.body).findByRole("menuitem", {
      name: "Settings",
    });
    expect(settings.className).toContain("py-3");
    // Help, and Sign out after it, as well.
    for (const name of ["Help", "Sign out"]) {
      expect(
        within(document.body).getByRole("menuitem", { name }).className,
      ).toContain("py-3");
    }
  });

  test("in a browser, the sidebar is there as before", async () => {
    inShell(false);
    serve([]);
    const { view } = renderApp("/");
    await view.findByRole("heading", { name: "Home" });
    expect(
      view.container.querySelector('[data-slot="sidebar-wrapper"]'),
    ).not.toBeNull();
    expect(
      view.container.querySelector('[data-slot="sidebar"]'),
    ).not.toBeNull();
    // The account is the sidebar's, named for the person: none is added at the top of the page.
    expect(view.queryByRole("button", { name: "Account" })).toBeNull();
  });
});

/** Where each "New conversation" on the page goes. */
function newConversationLinks(container: HTMLElement): (string | null)[] {
  return [...container.querySelectorAll("a")]
    .filter(
      (link) =>
        (link.getAttribute("aria-label") ?? link.textContent?.trim()) ===
        "New conversation",
    )
    .map((link) => link.getAttribute("href"));
}

describe("the Conversations page", () => {
  // Drawn in the shell, so the sidebar's own list of the same conversations is not on screen too.
  beforeEach(() => inShell(true));

  test("pinned first, unread marked", async () => {
    serve([
      channel("c-1", "Quarterly forecast"),
      channel("c-2", "Competitor pricing notes", {
        pinned: true,
        unread: true,
      }),
      channel("c-3", "Trip to Lisbon"),
    ]);
    const { view } = renderApp("/conversations");
    await view.findByText("Trip to Lisbon");
    const titles = [
      ...view.container.querySelectorAll('a[href^="/channel/c-"]'),
    ].map((row) => row.textContent ?? "");
    expect(
      titles.map((text) => text.match(/Competitor|Quarterly|Lisbon/)?.[0]),
    ).toEqual(["Competitor", "Quarterly", "Lisbon"]);
    expect(
      view.container.querySelectorAll('[data-slot="unread-dot"]'),
    ).toHaveLength(1);
    expect(
      view.getByRole("searchbox", { name: "Search conversations" }),
    ).toBeTruthy();
    expect(newConversationLinks(view.container)).toEqual(["/channel/new"]);
  });

  test("while it loads, nothing: no empty state, no error", async () => {
    serve("never");
    const { view } = renderApp("/conversations");
    await view.findByRole("heading", { name: "Conversations" });
    expect(view.queryByText("No conversations yet")).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
  });

  test("with none, says how one arrives; New conversation is in the title's row", async () => {
    serve([]);
    const { view } = renderApp("/conversations");
    await view.findByText("No conversations yet");
    // The panel's own, as on Desktop.
    expect(newConversationLinks(view.container)).toEqual(["/channel/new"]);
  });

  test("a failure says so and offers Try again", async () => {
    serve(500);
    const { view } = renderApp("/conversations");
    const alert = await view.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't load your conversations.");
    expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  test("it is the sidebar's Conversations panel, with the account in its title's row", async () => {
    serve([channel("c-1", "Quarterly forecast")]);
    const { view } = renderApp("/conversations");
    await view.findByText("Quarterly forecast");
    const panel = view.container.querySelector('[data-slot="section-panel"]');
    expect(panel).not.toBeNull();
    const header = panel?.querySelector('[data-slot="section-panel-header"]');
    expect(header?.textContent).toContain("Conversations");
    // New conversation, then the account, at the end of the title's row.
    const buttons = [
      ...(header as HTMLElement).querySelectorAll("a, button"),
    ].map((button) => button.getAttribute("aria-label"));
    expect(buttons).toEqual(["New conversation", "Account"]);
    expect(
      within(header as HTMLElement).getByRole("button", { name: "Account" }),
    ).toBeTruthy();
  });
});

describe("what the shell is told", () => {
  test("ready once, then each page's path, tab and sign-in, and openbot:open moves the page", async () => {
    inShell(true);
    const heard = listen();
    serve([]);
    const { view, router } = renderApp("/");
    await view.findByRole("heading", { name: "Home" });
    for (const path of ["/bots", "/conversations", "/", "/"]) {
      const event = new CustomEvent("openbot:open", {
        detail: { path },
        cancelable: true,
      });
      act(() => {
        window.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(true);
      await waitFor(() => expect(router.state.location.pathname).toBe(path));
    }
    await waitFor(() =>
      expect(heard).toEqual([
        { type: "ready" },
        {
          type: "route",
          path: "/",
          tab: "home",
          signedIn: false,
          canGoBack: false,
          depth: 1,
          scrollRestored: true,
        },
        {
          type: "route",
          path: "/bots",
          tab: "bots",
          signedIn: false,
          canGoBack: false,
          depth: 1,
          scrollRestored: true,
        },
        {
          type: "route",
          path: "/conversations",
          tab: "conversations",
          signedIn: false,
          canGoBack: false,
          depth: 1,
          scrollRestored: true,
        },
        {
          type: "route",
          path: "/",
          tab: "home",
          signedIn: false,
          canGoBack: false,
          depth: 1,
          scrollRestored: true,
        },
      ]),
    );
    // In the shell the tabs' stacks are the history: the web view's own stays one entry long.
    expect(router.history.length).toBe(1);
  });

  test("outside the shell, nothing", async () => {
    inShell(false);
    const heard = listen();
    serve([]);
    const { view } = renderApp("/");
    await view.findByRole("heading", { name: "Home" });
    expect(heard).toEqual([]);
  });
});

describe("the tabs' stacks in the shell", () => {
  /** The shell tapping a tab: `openbot:open` with the tab's root. */
  function tap(path: string) {
    act(() => {
      window.dispatchEvent(
        new CustomEvent("openbot:open", { detail: { path }, cancelable: true }),
      );
    });
  }
  const routes = (heard: unknown[]) =>
    heard.filter((m) => (m as { type: string }).type === "route") as {
      path: string;
      tab: string | null;
      canGoBack: boolean;
    }[];

  test("Back in a conversation goes back to where it was opened, and the page keeps its tab", async () => {
    inShell(true);
    const heard = listen();
    serve([channel("c-1", "Quarterly forecast")]);
    const { view, router } = renderApp("/bots");
    await view.findByText("The roster");
    await act(() =>
      router.navigate({
        to: "/channel/$channelId",
        params: { channelId: "c-1" },
      }),
    );
    await view.findByText("A conversation");
    // Opened from Bots: in Bots' stack, with somewhere to go back to.
    await waitFor(() =>
      expect(routes(heard).at(-1)).toMatchObject({
        path: "/channel/c-1",
        tab: "bots",
        canGoBack: true,
      }),
    );
    fireEvent.click(view.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/bots"));
    await waitFor(() =>
      expect(routes(heard).at(-1)).toMatchObject({
        path: "/bots",
        tab: "bots",
        canGoBack: false,
        depth: 1,
        scrollRestored: true,
      }),
    );
    // In the shell the stacks are the history: the web view's own stays one entry long.
    expect(router.history.length).toBe(1);
  });

  test("opened cold, a conversation's Back goes to the Chats list", async () => {
    inShell(true);
    serve([]);
    const { view, router } = renderApp("/channel/c-9");
    await view.findByText("A conversation");
    fireEvent.click(view.getByRole("button", { name: "Back" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/conversations"),
    );
  });

  test("switching away and back shows the tab where it was; tapping the current tab pops it to its root", async () => {
    inShell(true);
    serve([]);
    const { view, router } = renderApp("/conversations");
    await view.findByText("No conversations yet");
    await act(() =>
      router.navigate({
        to: "/channel/$channelId",
        params: { channelId: "c-2" },
      }),
    );
    await view.findByText("A conversation");
    tap("/bots");
    await view.findByText("The roster");
    tap("/conversations");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/channel/c-2"),
    );
    tap("/conversations");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/conversations"),
    );
  });

  test("openbot:back pops the current tab, and does nothing at its root", async () => {
    inShell(true);
    serve([]);
    const { view, router } = renderApp("/");
    await view.findByRole("heading", { name: "Home" });
    await act(() =>
      router.navigate({
        to: "/channel/$channelId",
        params: { channelId: "c-3" },
      }),
    );
    await view.findByText("A conversation");
    act(() => {
      window.dispatchEvent(new CustomEvent("openbot:back"));
    });
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    act(() => {
      window.dispatchEvent(new CustomEvent("openbot:back"));
    });
    await settleReactWork();
    expect(router.state.location.pathname).toBe("/");
  });

  test("outside the shell, navigation is the browser's history as before, and no Back is drawn", async () => {
    inShell(false);
    serve([]);
    const { view, router } = renderApp("/");
    await view.findByRole("heading", { name: "Home" });
    await act(() =>
      router.navigate({
        to: "/channel/$channelId",
        params: { channelId: "c-4" },
      }),
    );
    await view.findByText("A conversation");
    expect(router.history.length).toBe(2);
    expect(view.queryByRole("button", { name: "Back" })).toBeNull();
    act(() => {
      window.dispatchEvent(new CustomEvent("openbot:back"));
    });
    await settleReactWork();
    expect(router.state.location.pathname).toBe("/channel/c-4");
  });
});

describe("the app's swipe back", () => {
  type Heard = {
    type: string;
    direction?: string;
    depth?: number;
    path?: string;
    at: number;
    showing: string;
    /** Whether a menu was drawn over the page when the app heard it. */
    menu: boolean;
  };
  /**
   * What the app hears, with when and what the page was showing at that moment. On iOS through its
   * handler, which answers `will-navigate` with `openbot:navigate-ok` when `answer` is set; on Android
   * through its object, which never answers.
   */
  function hear(platform: "ios" | "android", answer = false): Heard[] {
    const heard: Heard[] = [];
    const page = window as unknown as Record<string, unknown>;
    page.__OPENBOT_NATIVE_SHELL__ = { platform, version: "0.1", bridge: 1 };
    forgetNativeShellForTests();
    const take = (message: Record<string, unknown>) => {
      heard.push({
        ...(message as { type: string }),
        at: performance.now(),
        showing: document.body.textContent ?? "",
        menu: document.querySelector('[role="menu"]') !== null,
      });
      if (answer && message.type === "will-navigate")
        window.dispatchEvent(new CustomEvent("openbot:navigate-ok"));
    };
    if (platform === "ios")
      page.webkit = {
        messageHandlers: { openbotShell: { postMessage: take } },
      };
    else
      page.OpenBotShellAndroid = {
        postMessage: (json: string) => take(JSON.parse(json)),
      };
    return heard;
  }
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).OpenBotShellAndroid;
  });
  const of = (heard: Heard[], type: string) =>
    heard.filter((message) => message.type === type);
  const toConversation = (channelId: string, replace = false) =>
    ({ to: "/channel/$channelId", params: { channelId }, replace }) as const;

  test("depth: 1 at a root, deeper as pages open, back down on Back, kept by a replace, a tab's own", async () => {
    inShell(true);
    const heard = hear("ios", true);
    serve([]);
    const { view, router } = renderApp("/conversations");
    await view.findByText("No conversations yet");
    await act(() => router.navigate(toConversation("c-1")));
    await view.findByText("A conversation");
    await act(() => router.navigate(toConversation("c-2", true)));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/channel/c-2"),
    );
    act(() => {
      window.dispatchEvent(
        new CustomEvent("openbot:open", {
          detail: { path: "/bots" },
          cancelable: true,
        }),
      );
    });
    await view.findByText("The roster");
    await waitFor(() =>
      expect(
        of(heard, "route").map(({ path, depth }) => [path, depth]),
      ).toEqual([
        ["/conversations", 1],
        ["/channel/c-1", 2],
        ["/channel/c-2", 2],
        ["/bots", 1],
      ]),
    );
  });

  test("a cold deep link starts at depth 2", async () => {
    inShell(true);
    const heard = hear("ios");
    serve([]);
    const { view } = renderApp("/channel/c-9");
    await view.findByText("A conversation");
    await waitFor(() =>
      expect(of(heard, "route")[0]).toMatchObject({
        path: "/channel/c-9",
        depth: 2,
        canGoBack: true,
      }),
    );
  });

  test("will-navigate comes before the page changes, with its direction and where it leads", async () => {
    inShell(true);
    const heard = hear("ios", true);
    serve([]);
    const { view, router } = renderApp("/conversations");
    await view.findByText("No conversations yet");
    await act(() => router.navigate(toConversation("c-1")));
    await view.findByText("A conversation");
    fireEvent.click(view.getByRole("button", { name: "Back" }));
    await view.findByText("No conversations yet");
    const announced = of(heard, "will-navigate");
    expect(
      announced.map(({ direction, depth }) => ({ direction, depth })),
    ).toEqual([
      { direction: "push", depth: 2 },
      { direction: "back", depth: 1 },
    ]);
    // Each while the page it leaves is still on screen.
    expect(announced[0]?.showing).toContain("No conversations yet");
    expect(announced[1]?.showing).toContain("A conversation");
  });

  /**
   * The waits for the app's answer that the page starts, and which of them ran out. What the page
   * asked for and what ended the wait are read here, never how long it took: an upper bound on a
   * real clock fails on a slow machine (`scripts/real-clock-bounds.ts`).
   */
  function answerWaits(): { ranOut: boolean }[] {
    const real = globalThis.setTimeout;
    const waits: { ranOut: boolean }[] = [];
    stopWatching = () => {
      globalThis.setTimeout = real;
    };
    globalThis.setTimeout = ((
      run: () => void,
      ms?: number,
      ...rest: unknown[]
    ) => {
      if (ms !== NAVIGATE_OK_MS) return real(run, ms, ...rest);
      const wait = { ranOut: false };
      waits.push(wait);
      return real(() => {
        wait.ranOut = true;
        run();
      }, ms);
    }) as typeof setTimeout;
    return waits;
  }
  let stopWatching: (() => void) | undefined;
  afterEach(() => {
    stopWatching?.();
    stopWatching = undefined;
  });

  test("on iOS with no answer the page goes ahead when its 120 ms wait runs out; with an answer, at once", async () => {
    expect(NAVIGATE_OK_MS).toBe(120);
    inShell(true);
    const silent = hear("ios");
    serve([]);
    const waits = answerWaits();
    const first = renderApp("/conversations");
    await first.view.findByText("No conversations yet");
    const asked = performance.now();
    await act(() => first.router.navigate(toConversation("c-1")));
    await first.view.findByText("A conversation");
    expect(of(silent, "will-navigate")).toHaveLength(1);
    // One wait, and it is what let the page go.
    expect(waits).toEqual([{ ranOut: true }]);
    expect(performance.now() - asked).toBeGreaterThanOrEqual(110);
    cleanup();

    inShell(true);
    const answering = hear("ios", true);
    serve([]);
    const second = renderApp("/conversations");
    await second.view.findByText("No conversations yet");
    await act(() => second.router.navigate(toConversation("c-1")));
    await second.view.findByText("A conversation");
    expect(of(answering, "will-navigate")).toHaveLength(1);
    // A second wait was started, and the answer ended it: it never ran out.
    expect(waits).toEqual([{ ranOut: true }, { ranOut: false }]);
  });

  test("on Android it is said and never waited for", async () => {
    inShell(true);
    const heard = hear("android");
    serve([]);
    const waits = answerWaits();
    const { view, router } = renderApp("/conversations");
    await view.findByText("No conversations yet");
    await act(() => router.navigate(toConversation("c-1")));
    await view.findByText("A conversation");
    expect(of(heard, "will-navigate")).toHaveLength(1);
    expect(waits).toHaveLength(0);
  });

  test("in a browser nothing is said or waited for", async () => {
    inShell(false);
    const heard = listen();
    serve([]);
    const { view, router } = renderApp("/conversations");
    await waitFor(() =>
      expect(view.getAllByText("No conversations yet").length).toBeGreaterThan(
        0,
      ),
    );
    await act(() => router.navigate(toConversation("c-1")));
    await view.findByText("A conversation");
    expect(heard).toEqual([]);
  });

  test("a page opened from the Account menu is announced only once the menu is gone", async () => {
    inShell(true);
    const heard = hear("ios", true);
    serve([]);
    const { view, router } = renderApp("/");
    await view.findByRole("heading", { name: "Home" });
    await userEvent
      .setup({ document: view.container.ownerDocument })
      .click(view.getByRole("button", { name: "Account" }));
    const settings = await within(document.body).findByRole("menuitem", {
      name: "Settings",
    });
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
    await userEvent
      .setup({ document: view.container.ownerDocument })
      .click(settings);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/settings"),
    );
    const announced = of(heard, "will-navigate");
    expect(announced).toHaveLength(1);
    // The app's picture of the page has no menu open in it.
    expect(announced[0]?.menu).toBe(false);
  });

  test("a sheet that closes as its page is left is no step: Back from the page opened returns to the page left", async () => {
    inShell(true);
    // Never answers, so the page change waits its 120 ms and the sheet's close arrives meanwhile.
    const heard = hear("ios");
    serve([]);
    const { view, router } = renderApp("/conversations");
    await view.findByText("No conversations yet");
    await act(() => router.navigate(toConversation("c-1")));
    await view.findByText("A conversation");
    // The conversation's Details sheet, open while the address says so: a step of its own.
    await act(() =>
      router.navigate({ href: "/channel/c-1?settings=true" } as never),
    );
    await waitFor(() =>
      expect(of(heard, "route").at(-1)).toMatchObject({ depth: 3 }),
    );
    const before = heard.length;
    await act(async () => {
      // A link in the sheet opens another page, and the sheet's close follows before the page goes.
      const opened = router.navigate(toConversation("c-2"));
      void router.navigate({ href: "/channel/c-1" } as never);
      await opened;
    });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/channel/c-2"),
    );
    await waitFor(() =>
      expect(of(heard, "route").at(-1)).toMatchObject({
        path: "/channel/c-2",
        depth: 4,
      }),
    );
    // The app hears that the page is coming and then of that page, and nothing of the one left.
    expect(
      heard.slice(before).map(({ type, path, depth }) => [type, path, depth]),
    ).toEqual([
      ["will-navigate", undefined, 4],
      ["route", "/channel/c-2", 4],
    ]);
    fireEvent.click(view.getByRole("button", { name: "Back" }));
    await waitFor(() =>
      expect(router.state.location.href).toBe("/channel/c-1?settings=true"),
    );
    await waitFor(() =>
      expect(of(heard, "route").at(-1)).toMatchObject({
        path: "/channel/c-1",
        depth: 3,
      }),
    );
  });

  test("the Chats tab's Needs you row opens its sheet: the shell's frame has it, as the app's frame does", async () => {
    inShell(true);
    hear("ios", true);
    serve([channel("c-1", "A conversation")]);
    const { view } = renderApp("/conversations");
    await view.findByText("A conversation");
    expect(view.queryByRole("dialog", { name: /Needs you/ })).toBeNull();
    fireEvent.click(view.getByRole("button", { name: /^Needs you/ }));
    // The sheet is drawn in a portal, outside the frame: found in the document.
    await waitFor(() =>
      expect(
        within(document.body).getByRole("dialog", { name: /Needs you/ }),
      ).toBeTruthy(),
    );
    fireEvent.click(
      within(document.body).getByRole("button", { name: "Close Needs you" }),
    );
    await waitFor(() =>
      expect(
        within(document.body).queryByRole("dialog", { name: /Needs you/ }),
      ).toBeNull(),
    );
  });

  test("a page that closes draws its X and no Back, though every other page under a tab's root has one", async () => {
    inShell(true);
    hear("ios", true);
    serve([]);
    const { view, router } = renderApp("/bots");
    await view.findByText("The roster");
    await act(() => router.navigate({ href: "/bot-admin/a-bot" } as never));
    await view.findByText("Its settings");
    // The X is the page's one way out (main's `close`): the shell adds no Back of its own beside it.
    expect(view.getByLabelText("Close").getAttribute("href")).toBe("/bots");
    expect(view.queryByRole("link", { name: "Back" })).toBeNull();
    expect(view.queryByRole("button", { name: "Back" })).toBeNull();
  });

  test("a sheet closed by its X is no page above it: one Back then leaves the conversation", async () => {
    inShell(true);
    const heard = hear("ios", true);
    serve([]);
    const { view, router } = renderApp("/conversations");
    await view.findByText("No conversations yet");
    await act(() => router.navigate(toConversation("c-1")));
    await view.findByText("A conversation");
    // The conversation's Details sheet, open while the address says so: a step of its own.
    await act(() =>
      router.navigate({ href: "/channel/c-1?settings=true" } as never),
    );
    await waitFor(() =>
      expect(of(heard, "route").at(-1)).toMatchObject({ depth: 3 }),
    );
    // Its X: a navigation to the conversation as it was.
    await act(() => router.navigate({ href: "/channel/c-1" } as never));
    await waitFor(() =>
      expect(of(heard, "route").at(-1)).toMatchObject({
        path: "/channel/c-1",
        depth: 2,
        canGoBack: true,
      }),
    );
    expect(shellTabState()).toMatchObject({ tab: "conversations", depth: 2 });
    fireEvent.click(view.getByRole("button", { name: "Back" }));
    await waitFor(() =>
      expect(router.state.location.href).toBe("/conversations"),
    );
  });

  test("a link to the page this one was opened from is Back to it, and said to the app as Back", async () => {
    inShell(true);
    const heard = hear("ios", true);
    serve([]);
    const { view, router } = renderApp("/conversations");
    await view.findByText("No conversations yet");
    await act(() => router.navigate(toConversation("c-1")));
    await view.findByText("A conversation");
    await act(() => router.navigate({ to: "/channel/new" }));
    await view.findByText("New conversation");
    // A Cancel that is a link to the conversation, at a place in it.
    await act(() =>
      router.navigate({ ...toConversation("c-1"), hash: "message-m-2" }),
    );
    await view.findByText("A conversation");
    expect(
      of(heard, "will-navigate").map(({ direction, depth }) => [
        direction,
        depth,
      ]),
    ).toEqual([
      ["push", 2],
      ["push", 3],
      ["back", 2],
    ]);
    await waitFor(() =>
      expect(of(heard, "route").at(-1)).toMatchObject({
        path: "/channel/c-1",
        depth: 2,
      }),
    );
    expect(router.state.location.hash).toBe("message-m-2");
    // One Back leaves the conversation: the page it came back from is not under it.
    fireEvent.click(view.getByRole("button", { name: "Back" }));
    await view.findByText("No conversations yet");
  });

  test("a page that puts the page it was opened from in its own place goes Back to it", async () => {
    inShell(true);
    const heard = hear("ios", true);
    serve([]);
    const { view, router } = renderApp("/conversations");
    await view.findByText("No conversations yet");
    await act(() => router.navigate(toConversation("c-1")));
    await view.findByText("A conversation");
    await act(() => router.navigate({ to: "/channel/new" }));
    await view.findByText("New conversation");
    // A form that leaves once it is sent, as Report a bug does.
    await act(() => router.navigate(toConversation("c-1", true)));
    await view.findByText("A conversation");
    expect(of(heard, "will-navigate").at(-1)).toMatchObject({
      direction: "back",
      depth: 2,
    });
    fireEvent.click(view.getByRole("button", { name: "Back" }));
    await view.findByText("No conversations yet");
    expect(of(heard, "will-navigate").at(-1)).toMatchObject({
      direction: "back",
      depth: 1,
    });
  });

  test("the tabs of one page change in place: Back from any of them leaves the page", async () => {
    inShell(true);
    const heard = hear("ios", true);
    serve([]);
    const { view, router } = renderApp("/bots");
    await view.findByRole("heading", { name: "Bots" });
    const go = (href: string) => act(() => router.navigate({ href } as never));
    const steps = () =>
      of(heard, "will-navigate").map(({ direction, depth }) => [
        direction,
        depth,
      ]);
    await go("/bots/research-bot");
    await go("/bots/research-bot/proactivity");
    await go("/bots/research-bot/settings");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/bots/research-bot/settings",
      ),
    );
    // The Bot's page is one step however many of its tabs were looked at.
    expect(steps()).toEqual([
      ["push", 2],
      ["replace", 2],
      ["replace", 2],
    ]);
    expect(shellTabState()).toMatchObject({ tab: "bots", depth: 2 });
    // A screen opened from a tab is a step, and goes back to that tab.
    await go("/bots/research-bot/skills");
    expect(shellTabState()).toMatchObject({ depth: 3 });
    act(() => {
      goBackInShell();
    });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/bots/research-bot/settings",
      ),
    );
    act(() => {
      goBackInShell();
    });
    await waitFor(() => expect(router.state.location.pathname).toBe("/bots"));
    expect(shellTabState()).toMatchObject({ tab: "bots", depth: 1 });
  });

  test("Back the app asks for is not announced back to it", async () => {
    inShell(true);
    const heard = hear("ios", true);
    serve([]);
    const { view, router } = renderApp("/conversations");
    await view.findByText("No conversations yet");
    await act(() => router.navigate(toConversation("c-1")));
    await view.findByText("A conversation");
    act(() => {
      window.dispatchEvent(new CustomEvent("openbot:back"));
    });
    await view.findByText("No conversations yet");
    expect(
      of(heard, "will-navigate").map(({ direction }) => direction),
    ).toEqual(["push"]);
    await waitFor(() =>
      expect(of(heard, "route").at(-1)).toMatchObject({
        path: "/conversations",
        depth: 1,
        scrollRestored: true,
      }),
    );
  });
});

describe("a Back while a list's scroll is being put back", () => {
  /** Frames the page asks for, run only when the test says: the scroll's restore is held meanwhile. */
  let frames: FrameRequestCallback[] = [];
  let realFrame: typeof window.requestAnimationFrame;
  beforeEach(() => {
    frames = [];
    realFrame = window.requestAnimationFrame;
    window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    }) as typeof window.requestAnimationFrame;
  });
  afterEach(() => {
    window.requestAnimationFrame = realFrame;
  });
  const runFrames = () =>
    act(() => {
      const now = frames;
      frames = [];
      for (const frame of now) frame(performance.now());
    });
  const routesOf = (heard: unknown[]) =>
    heard
      .filter((m) => (m as { type: string }).type === "route")
      .map((m) => (m as { path: string; depth: number }).path);
  const back = () =>
    act(() => {
      window.dispatchEvent(new CustomEvent("openbot:back"));
    });

  /** The Chats list scrolled down, then a conversation opened from it, then Back: the hold. */
  async function holding() {
    inShell(true);
    const heard = listen();
    serve(
      Array.from({ length: 30 }, (_, index) =>
        channel(`c-${index}`, `Conversation ${index}`),
      ),
    );
    const { view, router } = renderApp("/conversations");
    await view.findByText("Conversation 29");
    const list = view.container.querySelector(
      '[data-slot="section-panel"] [data-slot="sidebar-content"]',
    ) as HTMLElement;
    list.scrollTop = 400;
    await act(() =>
      router.navigate({
        to: "/channel/$channelId",
        params: { channelId: "c-3" },
      }),
    );
    await view.findByText("A conversation");
    await back();
    await view.findByText("Conversation 29");
    await settleReactWork();
    return { heard, view, router };
  }

  test("a second Back at the root does nothing, and the held route goes out once", async () => {
    const { heard, router } = await holding();
    // Held: the list has not been put back yet, so the root's route has not been said.
    expect(routesOf(heard).at(-1)).toBe("/channel/c-3");
    // Android's Back still read canGoBack true and asks again.
    await back();
    await settleReactWork();
    expect(router.state.location.pathname).toBe("/conversations");
    await runFrames();
    await waitFor(() =>
      expect(routesOf(heard)).toEqual([
        "/conversations",
        "/channel/c-3",
        "/conversations",
      ]),
    );
    await runFrames();
    await settleReactWork();
    expect(
      routesOf(heard).filter((path) => path === "/conversations"),
    ).toHaveLength(2);
  });

  test("a tab tap during the hold is not lost: the tapped tab is shown and reported", async () => {
    const { heard, view, router } = await holding();
    act(() => {
      window.dispatchEvent(
        new CustomEvent("openbot:open", {
          detail: { path: "/bots" },
          cancelable: true,
        }),
      );
    });
    await view.findByText("The roster");
    await runFrames();
    await waitFor(() => expect(routesOf(heard).at(-1)).toBe("/bots"));
    expect(router.state.location.pathname).toBe("/bots");
  });
});

describe("the Bots tab in the shell", () => {
  test("is the sidebar's Bots panel, with New Bot and the account in its title's row", async () => {
    inShell(true);
    serve([]);
    const rootRoute = createRootRoute({
      component: () => <ShellBots creating={false} onClose={() => {}} />,
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/bots"] }),
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
    const header = await waitFor(() => {
      const found = view.container.querySelector(
        '[data-slot="section-panel-header"]',
      );
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(header.textContent).toContain("Bots");
    expect(
      within(header).getByRole("button", { name: "New Bot" }),
    ).toBeTruthy();
    expect(
      within(header).getByRole("button", { name: "Account" }),
    ).toBeTruthy();
    expect(view.getByRole("searchbox", { name: "Search Bots" })).toBeTruthy();
  });

  // The tab has no page of its own to hold New Bot's sheet, so it holds the one the Bots page uses.
  test("New Bot's sheet opens over the tab when the address asks, and closing it says so", async () => {
    inShell(true);
    serve([]);
    const closed: (boolean | undefined)[] = [];
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <ShellBots creating onClose={(replace) => closed.push(replace)} />
        ),
      }),
      history: createMemoryHistory({ initialEntries: ["/bots?new=true"] }),
    });
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
    const sheet = await view.findByRole("dialog", { name: "New Bot" });
    expect(within(sheet).getByRole("textbox", { name: "Name" })).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    // Once, and without asking for the address to be replaced: Cancel is a step back, not a new Bot.
    expect(closed).toHaveLength(1);
    expect(closed[0]).toBeUndefined();
  });

  /*
   * The sizes the shell gives a Bot's row are rules in styles.css that go by the panel's own
   * markup, and the panel is reworked often. Twice a rework left a rule matching nothing, and a
   * row or a button on it at 36px in the phone app with every other test green. So each such rule
   * has to land on what the panel draws for an open Bot, and each press on the row has to be under
   * one of them.
   */
  test("every size its stylesheet gives a Bot's row lands on what the panel draws", async () => {
    inShell(true);
    serve([]);
    // 1 conversation with the Bot and more to read, so Show more is drawn under them.
    const served = global.fetch;
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1:3010");
      if (url.pathname === CONVERSATIONS_PATH && url.searchParams.has("botId"))
        return Response.json(
          conversationPage([channel("c-1", "Quarterly numbers")], "more"),
        );
      return served(input, init);
    }) as typeof fetch;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    client.setQueryData(agentKeys.list(false), [
      {
        id: "research",
        name: "Research Bot",
        title: "",
        roleDescription: "",
        avatarSeed: "research",
        lastConversationAt: null,
      } as unknown as AgentProfile,
    ]);
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => <ShellBots creating={false} onClose={() => {}} />,
      }),
      history: createMemoryHistory({ initialEntries: ["/bots"] }),
    });
    const view = render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
    const caret = await waitFor(() => {
      const found = view.container.querySelector<HTMLElement>(
        "[data-slot=bot-row] button[aria-expanded]",
      );
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    if (caret.getAttribute("aria-expanded") !== "true") fireEvent.click(caret);
    const more = await view.findByRole("button", { name: "Show more" });
    const row = caret.closest("[data-slot=bot-row]") as HTMLElement;
    // The Bot itself: the link to its page, which holds its name.
    const bot = within(row)
      .getByText("Research Bot")
      .closest("a") as HTMLElement;
    expect(bot.getAttribute("href")).toBe("/bots/research");
    const start = within(row).getByRole("link", {
      name: "New conversation with Research Bot",
    });

    // Every selector of a shell rule that names a Bot's row or a row under it, without the shell's
    // own mark on <html>, which this page does not carry.
    const styles = readFileSync(
      join(import.meta.dir, "..", "src", "styles.css"),
      "utf8",
    );
    const rules = [
      ...styles.matchAll(/^(html\[data-native-shell\][^{}]*)\{([^}]*)\}/gm),
    ].flatMap((rule) =>
      rule[1]
        .split(/,(?![^(]*\))/)
        .map((selector) => selector.replace(/\s+/g, " ").trim())
        .filter((selector) =>
          /bot-row|bots-templates|data-bot-list-action/.test(selector),
        )
        .map((selector) => ({
          selector: selector.replace("html[data-native-shell] ", ""),
          wide: /\bwidth:/.test(rule[2]),
        })),
    );
    expect(rules.length).toBeGreaterThanOrEqual(5);
    for (const { selector } of rules)
      expect({
        selector,
        lands: view.container.querySelectorAll(selector).length > 0,
      }).toEqual({ selector, lands: true });

    const templates = view.getByRole("link", { name: "Browse templates" });
    for (const [name, part] of [
      ["Browse templates", templates],
      ["the Bot's row", row],
      ["the Bot, which opens its page", bot],
      ["+, for a new conversation", start],
      ["the caret", caret],
      ["Show more", more],
    ] as const)
      expect({
        name,
        sized: rules.some(({ selector }) => part.matches(selector)),
      }).toEqual({ name, sized: true });
    // A rule that sets a width is for the squares. On the Bot it would cut its name to 44px, as
    // the old gear's rule did when the panel made the Bot a link (2026-12-22).
    expect({
      squared: rules.some(
        ({ selector, wide }) => wide && bot.matches(selector),
      ),
    }).toEqual({ squared: false });
  });
});

/**
 * The search box of the Chats tab, or of the page in a browser: 1 character says how many it takes,
 * a match lists it, no match says so, and clearing the box puts the whole list back.
 */
async function searchesInPlace(
  view: ReturnType<typeof render>,
  field: HTMLElement,
  empty: string,
) {
  // Only where the box is: in a browser the sidebar's own list stays beside the page.
  const scope = field.closest(
    '[data-slot="section-panel"], main',
  ) as HTMLElement;
  const user = userEvent.setup({ document: view.container.ownerDocument });
  // Emptied a key at a time, as a person does.
  const clear = () =>
    user.type(
      field,
      "{Backspace}".repeat((field as HTMLInputElement).value.length),
    );
  await user.type(field, "q");
  await within(scope).findByText(SEARCH_HINT);
  await clear();
  await user.type(field, "forecast");
  // The match, and only it: the list under the box is the search's results.
  await within(scope).findByText("Quarterly forecast");
  expect(within(scope).queryByText("Trip to Lisbon")).toBeNull();
  await clear();
  await user.type(field, "zebra");
  await within(scope).findByText(empty);
  await clear();
  await within(scope).findByText("Trip to Lisbon");
}

describe("searching the Chats tab", () => {
  test("its own field, not focused as the tab opens, searches in place", async () => {
    inShell(true);
    serve([
      channel("c-1", "Quarterly forecast"),
      channel("c-2", "Trip to Lisbon"),
    ]);
    const { view } = renderApp("/conversations");
    await view.findByText("Trip to Lisbon");
    const field = view.getByRole("searchbox", { name: "Search conversations" });
    // The keyboard does not come up by itself as the tab opens.
    expect(document.activeElement).not.toBe(field);
    await searchesInPlace(view, field, "No conversations match your search");
  });
});

describe("the Conversations page outside the shell", () => {
  test("has its own search, which searches in place as the panel's does", async () => {
    inShell(false);
    serve([
      channel("c-1", "Quarterly forecast"),
      channel("c-2", "Trip to Lisbon"),
    ]);
    const { view } = renderApp("/conversations");
    const field = await view.findByPlaceholderText("Search conversations");
    // The page's, not the panel's beside it ("Search…").
    expect(field.closest('[data-slot="section-panel"]')).toBeNull();
    await searchesInPlace(view, field, "No conversations match your search");
  });

  test("is the page it was: its own title, beside the sidebar's panel", async () => {
    inShell(false);
    serve([channel("c-1", "Quarterly forecast")]);
    const { view } = renderApp("/conversations");
    await waitFor(() =>
      expect(view.getAllByText("Quarterly forecast").length).toBeGreaterThan(0),
    );
    // The page's own h1, as before; the panel's title is the sidebar's h2.
    expect(
      view
        .getAllByRole("heading", { name: "Conversations" })
        .map((heading) => heading.tagName),
    ).toContain("H1");
  });
});

describe("when the shell hears ready", () => {
  /** Something a test settles by hand: a route's data, or a page's own. */
  function later() {
    let settle = () => {};
    const promise = new Promise<void>((resolve) => {
      settle = resolve;
    });
    return { promise, settle };
  }

  /**
   * A small app with the shell's reports at its root: `/` waits on `data` before it draws, showing
   * a skeleton meanwhile, then draws `page`; `/next` draws at once; `/sign` is the shell's quiet page.
   */
  function renderReady(
    path: string,
    { data, page }: { data?: Promise<void>; page?: () => ReactNode } = {},
  ) {
    const rootRoute = createRootRoute({
      component: () => (
        <Reports>
          <Outlet />
        </Reports>
      ),
    });
    const routes = [
      createRoute({
        path: "/",
        getParentRoute: () => rootRoute,
        loader: () => data,
        pendingMs: 0,
        pendingComponent: () => <div data-slot="skeleton" />,
        component: page ?? (() => <h1>Drawn</h1>),
      }),
      createRoute({
        path: "/next",
        getParentRoute: () => rootRoute,
        component: () => <h1>Next</h1>,
      }),
      createRoute({
        path: "/sign",
        getParentRoute: () => rootRoute,
        component: NativeSignedOut,
      }),
    ];
    const router = createRouter({
      routeTree: rootRoute.addChildren(routes),
      history: createMemoryHistory({ initialEntries: [path] }),
    });
    const view = render(<RouterProvider router={router as never} />);
    return { view, router };
  }

  const readies = (heard: unknown[]) =>
    heard.filter((message) => (message as { type: string }).type === "ready");

  test("not while the first page is still loading; once it has drawn, ready, then its route", async () => {
    inShell(true);
    const heard = listen();
    const data = later();
    const { view } = renderReady("/", { data: data.promise });
    await settleReactWork();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    // The skeleton is up; nothing a person can read, and no route reported ahead of ready.
    expect(view.queryByText("Drawn")).toBeNull();
    expect(heard).toEqual([]);
    await act(async () => data.settle());
    await view.findByText("Drawn");
    await waitFor(() =>
      expect(heard).toEqual([
        { type: "ready" },
        {
          type: "route",
          path: "/",
          tab: "home",
          signedIn: false,
          canGoBack: false,
          depth: 1,
          scrollRestored: true,
        },
      ]),
    );
  });

  test("a page whose own data is still loading is not drawn until its words are", async () => {
    inShell(true);
    const heard = listen();
    const own = later();
    function Page() {
      const [loaded, setLoaded] = useState(false);
      useEffect(() => {
        void own.promise.then(() => setLoaded(true));
      }, []);
      return loaded ? (
        <p>Three conversations</p>
      ) : (
        <span className="sr-only">Loading</span>
      );
    }
    const { view } = renderReady("/", { page: Page });
    await waitFor(() => expect(view.getByText("Loading")).toBeTruthy());
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(heard).toEqual([]);
    await act(async () => own.settle());
    await view.findByText("Three conversations");
    await waitFor(() => expect(heard[0]).toEqual({ type: "ready" }));
    expect(heard[1]).toEqual({
      type: "route",
      path: "/",
      tab: "home",
      signedIn: false,
      canGoBack: false,
      depth: 1,
      scrollRestored: true,
    });
  });

  test("once only, however many pages follow", async () => {
    inShell(true);
    const heard = listen();
    const { view, router } = renderReady("/");
    await view.findByText("Drawn");
    await act(() => router.navigate({ to: "/next" as never }));
    await view.findByText("Next");
    await act(() => router.navigate({ to: "/" }));
    await view.findByText("Drawn");
    // Ready, then a route for each page, each change of page announced first.
    await waitFor(() =>
      expect(
        heard.filter((m) => (m as { type: string }).type === "route"),
      ).toHaveLength(3),
    );
    expect(readies(heard)).toHaveLength(1);
    expect(heard[0]).toEqual({ type: "ready" });
    expect(heard.map((m) => (m as { type: string }).type)).toEqual([
      "ready",
      "route",
      "will-navigate",
      "route",
      "will-navigate",
      "route",
    ]);
  });

  test("signed out: the quiet page counts as drawn, and signed-out follows ready", async () => {
    inShell(true);
    const heard = listen();
    const { view } = renderReady("/sign");
    await waitFor(() =>
      expect(
        view.container.querySelector('[data-slot="native-signed-out"]'),
      ).not.toBeNull(),
    );
    await waitFor(() =>
      expect(heard).toEqual([
        { type: "ready" },
        { type: "signed-out" },
        {
          type: "route",
          path: "/sign",
          tab: null,
          signedIn: false,
          canGoBack: false,
          depth: 1,
          scrollRestored: true,
        },
      ]),
    );
  });

  test("a page that never draws still hands the screen over, after the fallback", async () => {
    inShell(true);
    forgetReadyForTests(60);
    const heard = listen();
    renderReady("/", { data: new Promise<void>(() => {}) });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(heard).toEqual([]);
    await waitFor(() => expect(heard).toEqual([{ type: "ready" }]));
  });
});

describe("signed out in the shell", () => {
  test("the quiet page tells the shell, and offers no way in of its own", () => {
    inShell(true);
    const heard = listen();
    const view = render(<NativeSignedOut />);
    expect(heard).toEqual([{ type: "signed-out" }]);
    expect(view.queryByRole("button")).toBeNull();
    expect(view.queryByRole("link")).toBeNull();
    // OpenBot's orb and nothing else, as the page shows while it starts.
    expect(view.container.querySelector('[data-orb="openbot"]')).not.toBeNull();
  });

  test("only ?native-sign-in=web asks for the web sign-in, and only in the shell", () => {
    inShell(true);
    expect(signsInNatively({})).toBe(true);
    expect(signsInNatively({ "native-sign-in": "failed" })).toBe(true);
    expect(signsInNatively({ "native-sign-in": "web" })).toBe(false);
    inShell(false);
    expect(signsInNatively({})).toBe(false);
  });
});

describe("the keyboard in the shell", () => {
  /** A field outside the pages, so it is still there after a move and only the shell can blur it. */
  function focusedField() {
    const field = document.createElement("input");
    field.type = "text";
    document.body.append(field);
    field.focus();
    expect(document.activeElement).toBe(field);
    return field;
  }

  test("moving to another page puts the keyboard away; a change of search alone does not", async () => {
    inShell(true);
    serve([]);
    const { view, router } = renderApp("/");
    await view.findByRole("heading", { name: "Home" });
    const field = focusedField();
    try {
      await act(() =>
        router.navigate({ to: "/", search: { q: "x" } as never }),
      );
      expect(document.activeElement).toBe(field);
      await act(() => router.navigate({ to: "/bots" }));
      await view.findByRole("heading", { name: "Bots" });
      expect(document.activeElement).not.toBe(field);
    } finally {
      field.remove();
    }
  });

  test("opening the Account menu takes the focus off a field", async () => {
    inShell(true);
    serve([]);
    const { view } = renderApp("/");
    await view.findByRole("heading", { name: "Home" });
    const field = focusedField();
    try {
      // A click alone, which moves no focus itself: what moves it is the menu opening.
      fireEvent.click(view.getByRole("button", { name: "Account" }));
      await within(document.body).findByRole("menuitem", { name: "Settings" });
      await waitFor(() => expect(document.activeElement).not.toBe(field));
    } finally {
      field.remove();
    }
  });

  test("a tap on a part of the page that does nothing puts the keyboard away; a tap on a button keeps it", async () => {
    inShell(true);
    serve([]);
    const { view } = renderApp("/");
    const heading = await view.findByRole("heading", { name: "Home" });
    const field = focusedField();
    const tap = (target: Element) => {
      fireEvent.pointerDown(target, { clientX: 20, clientY: 20 });
      fireEvent.pointerUp(target, { clientX: 22, clientY: 21 });
    };
    try {
      tap(view.getByRole("button", { name: "Account" }));
      expect(document.activeElement).toBe(field);
      // A drag that scrolls is cancelled by the browser, not a tap.
      fireEvent.pointerDown(heading, { clientX: 20, clientY: 20 });
      fireEvent.pointerCancel(heading);
      fireEvent.pointerUp(heading, { clientX: 20, clientY: 200 });
      expect(document.activeElement).toBe(field);
      tap(heading);
      expect(document.activeElement).not.toBe(field);
    } finally {
      field.remove();
    }
  });

  test("outside the shell the page leaves the keyboard alone", async () => {
    serve([]);
    const { view } = renderApp("/");
    const heading = await view.findByRole("heading", { name: "Home" });
    const field = focusedField();
    try {
      fireEvent.pointerDown(heading, { clientX: 20, clientY: 20 });
      fireEvent.pointerUp(heading, { clientX: 20, clientY: 20 });
      expect(document.activeElement).toBe(field);
    } finally {
      field.remove();
    }
  });
});

describe("what makes no sense in the shell", () => {
  test("no Home Screen push and no notifications of the page's own", () => {
    inShell(true);
    expect(webPushSupport()).toBe("unsupported");
    expect(notificationPermission()).toBe("unsupported");
  });

  /*
   * A browser with push, as Chrome is: a service worker, the Push API and notifications not yet
   * asked. The conversation's offer shows there, so the shell's half proves something.
   */
  function pushAvailable() {
    const page = window as unknown as Record<string, unknown>;
    page.PushManager = class {};
    page.Notification = { permission: "default" };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { getRegistration: async () => undefined },
    });
    return () => {
      delete page.PushManager;
      delete page.Notification;
      delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    };
  }

  test("a conversation offers notifications in a browser with push, and never in the shell", async () => {
    const restore = pushAvailable();
    try {
      localStorage.removeItem(NOTIFY_PROMPT_KEY);
      for (const shell of [false, true]) {
        inShell(shell);
        refreshNotificationPermission();
        const view = render(
          <QueryClientProvider client={queryClient}>
            <NotifyPrompt />
          </QueryClientProvider>,
        );
        if (shell) {
          // Once the read of this browser's subscription is over: the offer waits on it.
          await settleReactWork();
          await waitFor(() => expect(queryClient.isFetching()).toBe(0));
          await settleReactWork();
          expect(view.queryByLabelText("Enable notifications")).toBeNull();
          expect(
            view.container.querySelector("[data-notify-prompt]"),
          ).toBeNull();
        } else {
          expect(
            await view.findByLabelText("Enable notifications"),
          ).toBeTruthy();
        }
        cleanup();
        queryClient.clear();
      }
    } finally {
      restore();
      refreshNotificationPermission();
    }
  });
});
