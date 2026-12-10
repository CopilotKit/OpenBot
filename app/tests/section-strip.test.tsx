import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import {
  type BotAttention,
  botLifecycleKeys,
} from "@/lib/bot-lifecycle/queries";
import { channelKeys } from "@/lib/channels/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import {
  CONVERSATIONS,
  SectionProvider,
  sectionHasPanel,
  useOpenSection,
} from "@/lib/sections";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { SIDEBAR_STORAGE_KEY } from "@/lib/sidebar";
import { attentionOf } from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Each icon on the strip is a section, and the open section follows the page. Only Conversations
 * has a panel: a page whose section has none folds the panel away, and the Conversations icon (or
 * ⌘B) brings it back without leaving the page. None of that touches the person's own choice to keep
 * the panel open or closed.
 */

class OfflineWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  onclose = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  close() {}
  send() {}
}

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const clients: QueryClient[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/", width: 1280 });
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
});
beforeEach(() => {
  window.localStorage.clear();
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "not served" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

/** The app's frame as `routes/_authed/_app.tsx` draws it, without the page. */
function Frame() {
  const { section, show } = useOpenSection();
  return (
    <SidebarShell
      panel={{
        available: sectionHasPanel(section),
        reveal: () => show(CONVERSATIONS),
      }}
    >
      <AppSidebar />
    </SidebarShell>
  );
}

function renderApp(
  path: string,
  {
    deployment = {},
    openbotVersion,
    attention = [],
  }: {
    deployment?: Partial<DeploymentCapabilities>;
    openbotVersion?: string;
    /** What each Bot has waiting on the person, as the server answers it. */
    attention?: BotAttention[];
  } = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(queryClient);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    ...deployment,
  });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "maya",
    name: "Maya Chen",
    email: "maya@example.com",
    role: "user",
    onboarding: null,
    openbotVersion,
  });
  queryClient.setQueryData(userPreferencesQueryOptions("maya").queryKey, {
    messageListEmphasis: "thread",
    selfHostBannerDismissed: true,
    dismissedNotices: [],
    narration: null,
    skin: "openbot",
    proactive: "on",
  });
  queryClient.setQueryData(agentKeys.list(false), []);
  queryClient.setQueryDefaults(botLifecycleKeys.attention, {
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: false,
  });
  queryClient.setQueryData(botLifecycleKeys.attention, {
    bots: attention,
    lastPingId: null,
  });
  queryClient.setQueryData(channelKeys.list(), {
    pages: [{ channels: [], nextCursor: null }],
    pageParams: [""],
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <SectionProvider>
          <Frame />
        </SectionProvider>
      ),
      notFoundComponent: () => null,
    }),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, router, user: userEvent.setup({ document }) };
}

/** The app's sidebar, whose state says whether the panel is showing beside the strip. */
function sidebarState(view: ReturnType<typeof render>) {
  return view.container
    .querySelector('[data-slot="sidebar"][data-state]')
    ?.getAttribute("data-state");
}

test("on a page whose section has no panel, that section is current and the panel is folded away", async () => {
  const { view } = renderApp("/routines");
  const routines = await view.findByRole("link", { name: "Routines" });
  expect(routines.getAttribute("aria-current")).toBe("page");
  expect(sidebarState(view)).toBe("collapsed");
});

test("Conversations brings its panel back without leaving the page", async () => {
  const { view, router, user } = renderApp("/routines");
  await user.click(await view.findByRole("button", { name: "Chats" }));
  expect(sidebarState(view)).toBe("expanded");
  expect(router.state.location.pathname).toBe("/routines");
  expect(
    view.getByRole("button", { name: "Chats" }).getAttribute("aria-pressed"),
  ).toBe("true");
});

test("⌘B on a page with no panel opens Conversations' panel", async () => {
  const { view, user } = renderApp("/routines");
  await view.findByRole("link", { name: "Routines" });
  await user.keyboard("{Meta>}b{/Meta}");
  expect(sidebarState(view)).toBe("expanded");
  expect(
    view.getByRole("button", { name: "Chats" }).getAttribute("aria-pressed"),
  ).toBe("true");
});

test("a page no section owns keeps the section that was open", async () => {
  const { view, router } = renderApp("/routines");
  await view.findByRole("link", { name: "Routines" });
  await act(() => router.navigate({ to: "/teams" }));
  const routines = view.getByRole("link", { name: "Routines" });
  expect(routines.hasAttribute("data-active")).toBe(true);
  // Shown open, but Teams is the page: a screen reader is not told Routines is.
  expect(routines.getAttribute("aria-current")).toBeNull();
  await act(() => router.navigate({ to: "/routines" }));
  expect(
    view.getByRole("link", { name: "Routines" }).getAttribute("aria-current"),
  ).toBe("page");
});

/*
 * Found in review: the section kept for such a page was the last one a page belonged to, so a panel
 * opened from the strip was taken back. On a Bot's page, Conversations opened, then Teams from the
 * account menu: the Bots panel came back.
 */
test("a page no section owns keeps a panel opened from the strip", async () => {
  const { view, router, user } = renderApp("/bots");
  await view.findByRole("heading", { level: 2, name: "Bots" });
  await user.click(view.getByRole("button", { name: "Chats" }));
  await view.findByRole("heading", { level: 2, name: "Conversations" });
  await act(() => router.navigate({ to: "/teams" }));
  expect(
    view.getByRole("button", { name: "Chats" }).getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    view.getByRole("heading", { level: 2, name: "Conversations" }),
  ).toBeTruthy();
});

/** The strip's items that are drawn open. */
function openItems(view: ReturnType<typeof render>) {
  return [
    ...view.container.querySelectorAll('[data-slot="strip-item"][data-active]'),
  ];
}

/*
 * #2852: the orb at the top of the strip went home but lit Chats and showed the Conversations
 * panel. Home is a section of its own now, first on the strip, with its own panel, and the orb
 * presses as Bots' icon does.
 */
test("home is a section of its own: the orb, named Home, is drawn open with Home's panel beside it", async () => {
  const { view, router, user } = renderApp("/");
  await view.findByRole("heading", { level: 2, name: "Home" });
  const orb = view.getByRole("link", { name: "Home" });
  expect(orb.getAttribute("href")).toBe("/");
  expect(orb.getAttribute("aria-current")).toBe("page");
  expect(openItems(view)).toEqual([orb]);
  expect(
    view.getByRole("button", { name: "Chats" }).getAttribute("aria-pressed"),
  ).toBe("false");
  expect(sidebarState(view)).toBe("expanded");

  // Pressed on home with its panel showing, it hides the panel, and shows it again.
  await user.click(orb);
  expect(sidebarState(view)).toBe("collapsed");
  await user.click(orb);
  expect(sidebarState(view)).toBe("expanded");

  // Chats shows the Conversations panel over home; the orb brings Home's back.
  await user.click(view.getByRole("button", { name: "Chats" }));
  await view.findByRole("heading", { level: 2, name: "Conversations" });
  expect(openItems(view)).toEqual([
    view.getByRole("button", { name: "Chats" }),
  ]);
  await user.click(orb);
  await view.findByRole("heading", { level: 2, name: "Home" });
  expect(openItems(view)).toEqual([orb]);
  expect(router.state.location.pathname).toBe("/");

  // From another section's page it goes home, with Home's panel.
  await user.click(view.getByRole("link", { name: "Routines" }));
  expect(sidebarState(view)).toBe("collapsed");
  expect(orb.hasAttribute("data-active")).toBe(false);
  await user.click(orb);
  expect(router.state.location.pathname).toBe("/");
  expect(openItems(view)).toEqual([orb]);
  expect(sidebarState(view)).toBe("expanded");
  await view.findByRole("heading", { level: 2, name: "Home" });
});

test("Home's panel lists the Bots waiting on the person, most first, each opening where it waits", async () => {
  const { view, router, user } = renderApp("/", {
    attention: [
      attentionOf("expenses", "Expenses", {
        questions: 1,
        waitingIn: "channel-plan",
      }),
      attentionOf("knowledge", "Knowledge", {
        approvals: 2,
        tasks: { needsInput: 0, ready: 0, failed: 1 },
      }),
      // Unread messages are news, not something the Bot is stopped on: not listed.
      attentionOf("quiet", "Quiet", { unread: 3 }),
    ],
  });
  const heading = await view.findByRole("heading", { level: 2, name: "Home" });
  const panel = heading.closest<HTMLElement>('[data-slot="section-panel"]');
  if (!panel) throw new Error("Home's panel is not drawn");
  const rows = within(panel).getAllByRole("link");
  // Knowledge has three things waiting, Expenses one.
  expect(rows.map((row) => row.getAttribute("href"))).toEqual([
    "/bots/knowledge",
    "/channel/channel-plan",
  ]);
  expect(rows[0]?.getAttribute("aria-label")).toStartWith("Knowledge");
  expect(rows[1]?.getAttribute("aria-label")).toStartWith("Expenses");

  // The conversation it waits in opens with the Conversations panel, where it is listed.
  await user.click(rows[1] as HTMLElement);
  expect(router.state.location.pathname).toBe("/channel/channel-plan");
  await view.findByRole("heading", { level: 2, name: "Conversations" });
  expect(
    view.getByRole("link", { name: "Home" }).hasAttribute("data-active"),
  ).toBe(false);
});

/*
 * Found in review: switching panels unmounted the one left, so going back lost where it was
 * scrolled.
 */
test("going to the Bots panel and back finds the Conversations panel as it was left", async () => {
  // A new conversation's page, which is Conversations': home has its own panel.
  const { view, user } = renderApp("/channel/new");
  const heading = await view.findByRole("heading", {
    level: 2,
    name: "Conversations",
  });
  const panel = heading.closest('[data-slot="section-panel"]');
  expect(panel).not.toBeNull();
  await user.click(view.getByRole("link", { name: "Bots" }));
  await view.findByRole("heading", { level: 2, name: "Bots" });
  expect(
    view.queryByRole("heading", { level: 2, name: "Conversations" }),
  ).toBeNull();
  await user.click(view.getByRole("button", { name: "Chats" }));
  const back = await view.findByRole("heading", {
    level: 2,
    name: "Conversations",
  });
  expect(view.queryByRole("heading", { level: 2, name: "Bots" })).toBeNull();
  // The same panel, kept mounted out of sight: not a new one drawn from scratch.
  expect(back.closest('[data-slot="section-panel"]')).toBe(panel);
});

test("a panel the person closed stays closed, in storage too, after a page with no panel", async () => {
  window.localStorage.setItem(SIDEBAR_STORAGE_KEY, "collapsed");
  const { view, router } = renderApp("/");
  await view.findByRole("button", { name: "Chats" });
  expect(sidebarState(view)).toBe("collapsed");
  await act(() => router.navigate({ to: "/bots" }));
  await act(() => router.navigate({ to: "/" }));
  await waitFor(() => expect(sidebarState(view)).toBe("collapsed"));
  expect(window.localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBe("collapsed");
});

test("one open bar, beside the open section, and it goes with the section opened next", async () => {
  const { view, user } = renderApp("/routines");
  const routines = await view.findByRole("link", { name: "Routines" });
  const bars = () => [
    ...view.container.querySelectorAll('[data-slot="strip-open-bar"]'),
  ];
  expect(bars()).toHaveLength(1);
  expect(routines.contains(bars()[0] ?? null)).toBe(true);

  await user.click(view.getByRole("link", { name: "Bots" }));
  await waitFor(() =>
    expect(
      view.getByRole("link", { name: "Bots" }).contains(bars()[0] ?? null),
    ).toBe(true),
  );
  expect(bars()).toHaveLength(1);
});

test("clicking the open Conversations icon hides its panel, and clicking it again shows it", async () => {
  const { view, user } = renderApp("/channel/new");
  const conversations = await view.findByRole("button", { name: "Chats" });
  expect(sidebarState(view)).toBe("expanded");
  await user.click(conversations);
  expect(sidebarState(view)).toBe("collapsed");
  await user.click(conversations);
  expect(sidebarState(view)).toBe("expanded");
});

/*
 * Found in dogfooding: on Routines, the Routines icon could not be chosen. Bots on the strip opened
 * Conversations' panel instead (opening the panel on a page with none asked for Conversations, and
 * that came last), and once Bots was open, Routines' own icon did nothing: its link went to the page
 * already open, so the page never took the strip back. Bots stayed lit beside Routines.
 */
test("on Routines, Bots and then Routines lights Routines and folds the panel away", async () => {
  const { view, router, user } = renderApp("/routines");
  await user.click(await view.findByRole("link", { name: "Bots" }));
  await view.findByRole("heading", { level: 2, name: "Bots" });
  expect(
    view.getByRole("link", { name: "Bots" }).hasAttribute("data-active"),
  ).toBe(true);
  expect(sidebarState(view)).toBe("expanded");
  await user.click(view.getByRole("link", { name: "Routines" }));
  expect(router.state.location.pathname).toBe("/routines");
  const routines = view.getByRole("link", { name: "Routines" });
  expect(routines.hasAttribute("data-active")).toBe(true);
  expect(routines.getAttribute("aria-current")).toBe("page");
  expect(
    view.getByRole("link", { name: "Bots" }).hasAttribute("data-active"),
  ).toBe(false);
  expect(sidebarState(view)).toBe("collapsed");
  // And back again: Bots lights and shows its panel once more.
  await user.click(view.getByRole("link", { name: "Bots" }));
  expect(
    view.getByRole("link", { name: "Bots" }).hasAttribute("data-active"),
  ).toBe(true);
  expect(sidebarState(view)).toBe("expanded");
});

test("on Routines, with Bots opened by way of Conversations, Routines lights Routines again", async () => {
  const { view, user } = renderApp("/routines");
  await user.click(await view.findByRole("button", { name: "Chats" }));
  await user.click(view.getByRole("link", { name: "Bots" }));
  await view.findByRole("heading", { level: 2, name: "Bots" });
  await user.click(view.getByRole("link", { name: "Routines" }));
  expect(
    view.getByRole("link", { name: "Routines" }).hasAttribute("data-active"),
  ).toBe(true);
  expect(
    view.getByRole("link", { name: "Bots" }).hasAttribute("data-active"),
  ).toBe(false);
  expect(sidebarState(view)).toBe("collapsed");
});

/*
 * Reported from dogfooding: Bots on the strip opened only its panel and left the page alone, so the
 * Bots page (yours, shared with you, included with OpenBot) had no way in from the strip. It now opens
 * that page with the panel beside it, as Claude's Projects and ChatGPT's GPTs open their full page.
 * bots-rail-page-browser.test.tsx proves it in a real browser.
 */
test("Bots on the strip opens the Bots page with the Bots panel beside it", async () => {
  const { view, router, user } = renderApp("/");
  await user.click(await view.findByRole("link", { name: "Bots" }));
  await view.findByRole("heading", { level: 2, name: "Bots" });
  expect(router.state.location.pathname).toBe("/bots");
  const bots = view.getByRole("link", { name: "Bots" });
  expect(bots.hasAttribute("data-active")).toBe(true);
  expect(bots.getAttribute("aria-current")).toBe("page");
  expect(sidebarState(view)).toBe("expanded");
  // Pressed again on its page with its panel showing, it folds the panel away, as Conversations does.
  await user.click(bots);
  expect(sidebarState(view)).toBe("collapsed");
  expect(router.state.location.pathname).toBe("/bots");
  await user.click(bots);
  expect(sidebarState(view)).toBe("expanded");
});

/*
 * Found while making Bots a link: a panel opened from the strip came back with the page it was opened
 * on. Conversations opened on Routines, then another page, then Routines again showed Conversations'
 * panel over Routines, with Routines' icon dark.
 */
test("a panel opened over a page is gone once the page changes, even on coming back to it", async () => {
  const { view, router, user } = renderApp("/routines");
  await user.click(await view.findByRole("button", { name: "Chats" }));
  await view.findByRole("heading", { level: 2, name: "Conversations" });
  await act(() => router.navigate({ to: "/memory" }));
  await act(() => router.navigate({ to: "/routines" }));
  const routines = view.getByRole("link", { name: "Routines" });
  expect(routines.hasAttribute("data-active")).toBe(true);
  expect(
    view.getByRole("button", { name: "Chats" }).getAttribute("aria-pressed"),
  ).toBe("false");
  expect(sidebarState(view)).toBe("collapsed");
});

test("from a Bot's page, Bots on the strip goes back to the Bots page", async () => {
  const { view, router, user } = renderApp("/bots/research");
  await view.findByRole("heading", { level: 2, name: "Bots" });
  await user.click(view.getByRole("link", { name: "Bots" }));
  expect(router.state.location.pathname).toBe("/bots");
  // The panel stays: the press went to the page, it did not fold the panel.
  expect(sidebarState(view)).toBe("expanded");
});

test("a panel the person closed opens beside the Bots page when Bots is pressed", async () => {
  window.localStorage.setItem(SIDEBAR_STORAGE_KEY, "collapsed");
  const { view, router, user } = renderApp("/");
  await user.click(await view.findByRole("link", { name: "Bots" }));
  expect(router.state.location.pathname).toBe("/bots");
  expect(sidebarState(view)).toBe("expanded");
});

/** The version as the strip draws it, outside any menu: what a screenshot of the page shows. */
function stripVersion(view: ReturnType<typeof render>) {
  return (
    view.container.querySelector(
      '[data-slot="strip"] [data-slot="openbot-version"]',
    )?.textContent ?? null
  );
}

/*
 * Reported from OpenBot Cloud: screenshots sent with a bug report never said which release they were
 * taken on. Since the strip, the version was only inside the account menu, and the strip's foot
 * showed the person's initials and nothing else. On Cloud it now sits under them, on every page.
 */
test("on OpenBot Cloud the strip shows the release the server runs, with no menu open", async () => {
  const { view, user } = renderApp("/", {
    deployment: { hostedSignIn: true },
    openbotVersion: "main-20261113-9",
  });
  await view.findByRole("button", { name: "Chats" });
  await waitFor(() => expect(stripVersion(view)).toBe("main-20261113-9"));
  expect(view.queryByRole("menu")).toBeNull();
  // The account menu still says it too, under Help.
  await user.click(view.getByRole("button", { name: "Maya Chen" }));
  const menu = await view.findByRole("menu");
  await user.click(within(menu).getByRole("menuitem", { name: "Help" }));
  await waitFor(() =>
    expect(
      document.querySelector(
        '[data-slot="help-version"] [data-slot="openbot-version"]',
      )?.textContent,
    ).toBe("main-20261113-9"),
  );
});

test("on OpenBot Cloud a release's number reads with its v, on a page with no panel too", async () => {
  const { view } = renderApp("/routines", {
    deployment: { hostedSignIn: true },
    openbotVersion: "1.2.0",
  });
  await view.findByRole("link", { name: "Routines" });
  await waitFor(() => expect(stripVersion(view)).toBe("v1.2.0"));
});

test("an OpenBot a company runs itself, and the personal edition, keep the version in the account menu only", async () => {
  for (const deployment of [
    { hostedSignIn: false },
    { hostedSignIn: false, edition: "personal" as const },
  ]) {
    const { view } = renderApp("/", {
      deployment,
      openbotVersion: "1.2.0",
    });
    await view.findByRole("button", { name: "Chats" });
    expect(stripVersion(view)).toBeNull();
    cleanup();
  }
});

test("on OpenBot Cloud, a server with no version to give shows none on the strip", async () => {
  const { view } = renderApp("/", { deployment: { hostedSignIn: true } });
  await view.findByRole("button", { name: "Chats" });
  expect(stripVersion(view)).toBeNull();
});
