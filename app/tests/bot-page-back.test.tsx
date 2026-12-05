import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  type RouterHistory,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MotionGlobalConfig } from "motion/react";
import { useState } from "react";
import { AgentProfile } from "@/components/agents/agent-profile";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { BotProfileRoutePage } from "@/components/bot-profile/page";
import { BotRoster } from "@/components/bots/bot-roster";
import { PageShell } from "@/components/layout/page-shell";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import {
  CommandMenu,
  openCommandMenu,
} from "@/components/navigation/command-menu";
import type { AgentProfile as Bot } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { useNamesConversationPage } from "@/lib/channels/names-page";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  SectionProvider,
  sectionHasPanel,
  useOpenSection,
} from "@/lib/sections";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import {
  activityResponse,
  answerBotAttention,
  answerBotsList,
  botOperationPath,
  botPath,
  botResponse,
  handoffResponse,
  lifecycleOf,
  lifecycleResponse,
} from "./bots-api";
import { CONVERSATIONS_PATH, conversationPage } from "./conversations-api";
import { pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A Bot's page goes back where it was opened from, and says so (lib/came-from.ts).
 *
 * Reported by Atai: "when clicking on bot, the bot settings page opens. it has a navigate back to all
 * bots which makes no sense since we did not come from all bots page." Its Back said "‹ Bots" from
 * the sidebar's gear and from a conversation as much as from the roster. Now it says the page it was
 * opened from and goes there: the conversation by its title, the roster as Bots, another Bot by its
 * name, any other page by its title. Coming back up from the Bot's own pages, or reloading, keeps it.
 * Opened with no way in of the app's, a pasted link or a new tab, it is "‹ Bots".
 *
 * The sidebar, the conversation's Bot pane, the roster and the Bot's page are the app's own; the
 * conversation's page is only what it says about itself and its Bot pane.
 */

class OfflineWebSocket extends EventTarget {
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
  // The sidebar's Bots open and close with motion this stand-in browser never finishes.
  MotionGlobalConfig.skipAnimations = true;
  GlobalRegistrator.register({ url: "http://localhost/", width: 1280 });
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  window.localStorage.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  MotionGlobalConfig.skipAnimations = false;
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

function bot(id: string, name: string): Bot {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    id,
    name,
    title: "",
    roleDescription: `${name} helps.`,
    avatarSeed: id,
    visibility: "private",
    endpoint: null,
    builtIn: true,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    systemOwned: false,
    canManage: true,
    mine: true,
    lastConversationAt: "2026-11-20T10:00:00.000Z",
  } as Bot;
}

const EXPENSES = bot("expenses", "Expenses");
const RESEARCH = bot("research", "Research");
const BOTS = [EXPENSES, RESEARCH];

/** A conversation with Expenses, which the sidebar calls by its summary. */
const WEEKLY = {
  id: "c-1",
  name: "Expenses",
  agentIds: [EXPENSES.id],
  threadId: "t-c-1",
  active: true,
  lastMessageAt: "2026-11-20T10:00:00.000Z",
  summary: "Weekly priorities",
  lastMessage: "Weekly priorities",
  lastMessageAgentId: EXPENSES.id,
  createdAt: "2026-11-20T10:00:00.000Z",
  pinned: false,
  lastReadAt: "2026-11-20T10:00:00.000Z",
};

/** The server: two Bots, one conversation with Expenses, and an empty answer for the rest. */
function serve() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    const list =
      answerBotsList(input, init, { visible: BOTS }) ??
      answerBotAttention(input, init, { bots: [] });
    if (list) return list;
    if (path === CONVERSATIONS_PATH) {
      const botId = new URL(String(input), "http://localhost").searchParams.get(
        "botId",
      );
      return Response.json(
        conversationPage(!botId || botId === EXPENSES.id ? [WEEKLY] : []),
      );
    }
    for (const one of BOTS) {
      if (path === botPath(one.id)) return botResponse(one);
      if (path === botOperationPath(one.id, "lifecycle"))
        return lifecycleResponse(lifecycleOf(one.id));
      if (path === botOperationPath(one.id, "activity"))
        return activityResponse();
      if (path === botOperationPath(one.id, "handoff"))
        return handoffResponse();
      if (path === `${botPath(one.id)}/grants`)
        return Response.json({ grants: [], nextCursor: null });
    }
    return Response.json({});
  }) as unknown as typeof fetch;
}

/** The app's frame: the sidebar, and the page beside it. */
function Frame() {
  const { section, show } = useOpenSection();
  return (
    <SidebarShell
      panel={{
        available: sectionHasPanel(section),
        reveal: () => show("conversations"),
      }}
    >
      <AppSidebar />
      <main>
        <Outlet />
      </main>
      <CommandMenu />
    </SidebarShell>
  );
}

/** A conversation's page: its title for the Bot page's Back, and its Bot's pane with Open. */
function ConversationPage() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  useNamesConversationPage(channelId);
  return (
    <section aria-label="Conversation">
      <AgentProfile agentId={EXPENSES.id} />
    </section>
  );
}

function routes() {
  const root = createRootRoute({
    component: () => (
      <SectionProvider>
        <Frame />
      </SectionProvider>
    ),
    notFoundComponent: () => null,
  });
  const page = (path: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: () => root, path, component });
  return root.addChildren([
    page("/channel/$channelId", ConversationPage),
    page("/bots", () => (
      <PageShell title="Bots">
        <BotRoster />
      </PageShell>
    )),
    page("/bots/$agentId", function Bot() {
      const { agentId } = useParams({ strict: false }) as { agentId: string };
      return <BotProfileRoutePage agentId={agentId} key={agentId} />;
    }),
    page("/bots/$agentId/activity", function Activity() {
      const { agentId } = useParams({ strict: false }) as { agentId: string };
      return (
        <BotSubpage
          agentId={agentId}
          description="What it is doing."
          title="Activity"
        >
          {() => null}
        </BotSubpage>
      );
    }),
    page("/settings", () => (
      <PageShell title="Settings">
        <Link params={{ agentId: EXPENSES.id }} to="/bots/$agentId">
          Plain link
        </Link>
      </PageShell>
    )),
    // A page with a sheet over it that says its own title while it is open.
    page("/routines", function Routines() {
      const [open, setOpen] = useState(false);
      return (
        <PageShell title="Routines">
          <button onClick={() => setOpen(!open)} type="button">
            {open ? "Close sheet" : "Open sheet"}
          </button>
          {open ? <PageShell title="New routine">{null}</PageShell> : null}
        </PageShell>
      );
    }),
    // A page that says nothing about what it is called.
    page("/unnamed", () => <p>Somewhere</p>),
  ]);
}

function draw(history: RouterHistory) {
  serve();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(queryClient);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "maya",
    name: "Maya Chen",
    email: "maya@example.com",
    role: "user",
    onboarding: null,
  });
  queryClient.setQueryData(userPreferencesQueryOptions("maya").queryKey, {
    messageListEmphasis: "thread",
    selfHostBannerDismissed: true,
    dismissedNotices: [],
    narration: null,
    skin: "openbot",
    proactive: "on",
  });
  const router = createRouter({ routeTree: routes(), history });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router, user: userEvent.setup({ document }) };
}

const drawAt = (path: string) =>
  draw(createMemoryHistory({ initialEntries: [path] }));

type View = ReturnType<typeof render>;

/** The Bot page's Back: the first link in the page, in the bar above its title. */
async function backOf(view: View, title: string) {
  await view.findByRole("heading", { level: 1, name: title });
  const link = view.container.querySelector("main a");
  if (!link) throw new Error(`no Back on ${title}'s page`);
  return { label: link.textContent?.trim(), href: link.getAttribute("href") };
}

/** Press the Back at the head of the page. */
async function pressBack(
  view: View,
  user: ReturnType<typeof userEvent.setup>,
  label: string,
) {
  const main = view.container.querySelector("main") as HTMLElement;
  // A Button drawn as a link, as every page's Back is.
  await user.click(within(main).getByRole("button", { name: label }));
}

/** Open the sidebar's Bots panel, open a Bot in it, and press its gear. */
async function gearOf(
  view: View,
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  const strip = await waitFor(() => {
    const found =
      view.container.querySelector<HTMLElement>("[data-slot=strip]");
    if (!found) throw new Error("the sidebar isn't drawn yet");
    return found;
  });
  const panelOpen = () =>
    view.queryByRole("heading", { level: 2, name: "Bots" });
  if (!panelOpen())
    await user.click(within(strip).getByRole("button", { name: /^Bots/ }));
  await view.findByRole("heading", { level: 2, name: "Bots" });
  const gear = () => view.queryByRole("link", { name: `${name} settings` });
  if (!gear())
    await user.click(
      await view.findByRole("button", {
        name: new RegExp(`^${name}(?!.* settings$)`),
      }),
    );
  await user.click(await view.findByRole("link", { name: `${name} settings` }));
}

test("from a conversation, the sidebar's gear opens a Bot whose Back goes back to the conversation by its title", async () => {
  const { view, user, router } = drawAt("/channel/c-1");
  await view.findByRole("region", { name: "Conversation" });
  await gearOf(view, user, "Expenses");

  const back = await backOf(view, "Expenses");
  expect(back).toEqual({ label: "Weekly priorities", href: "/channel/c-1" });

  await pressBack(view, user, "Weekly priorities");
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/c-1"),
  );
});

test("Open in the conversation's Bot pane opens a Bot whose Back goes back to the conversation, as it was left", async () => {
  const { view, user, router } = drawAt("/channel/c-1?settings=true");
  const pane = await view.findByRole("region", { name: "Conversation" });
  await user.click(
    await within(pane).findByRole("button", { name: "Open Expenses" }),
  );

  const back = await backOf(view, "Expenses");
  expect(back.label).toBe("Weekly priorities");

  await pressBack(view, user, "Weekly priorities");
  await waitFor(() =>
    expect(router.state.location.href).toBe("/channel/c-1?settings=true"),
  );
});

test("from the command menu, Back goes back to the page it was opened over", async () => {
  const { view, user, router } = drawAt("/channel/c-1");
  await view.findByRole("region", { name: "Conversation" });
  act(() => openCommandMenu());
  const menu = await view.findByRole("dialog");
  await user.click(
    await within(menu).findByRole("option", { name: /Research/ }),
  );

  expect(await backOf(view, "Research")).toEqual({
    label: "Weekly priorities",
    href: "/channel/c-1",
  });
  await pressBack(view, user, "Weekly priorities");
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/channel/c-1"),
  );
});

test("from the roster, Back is Bots", async () => {
  const { view, user, router } = drawAt("/bots");
  await view.findByRole("heading", { level: 1, name: "Bots" });
  const main = view.container.querySelector("main") as HTMLElement;
  await user.click(await within(main).findByRole("link", { name: /Research/ }));

  expect(await backOf(view, "Research")).toEqual({
    label: "Bots",
    href: "/bots",
  });
  await pressBack(view, user, "Bots");
  await waitFor(() => expect(router.state.location.pathname).toBe("/bots"));
});

test("from another Bot's page, Back names that Bot, and that Bot's page still has its own way back", async () => {
  const { view, user, router } = drawAt("/channel/c-1");
  await view.findByRole("region", { name: "Conversation" });
  await gearOf(view, user, "Expenses");
  await backOf(view, "Expenses");

  await gearOf(view, user, "Research");
  expect(await backOf(view, "Research")).toEqual({
    label: "Expenses",
    href: "/bots/expenses",
  });

  await pressBack(view, user, "Expenses");
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/bots/expenses"),
  );
  expect((await backOf(view, "Expenses")).label).toBe("Weekly priorities");
});

test("coming back up from the Bot's own pages keeps its way back", async () => {
  const { view, user, router } = drawAt("/channel/c-1");
  await view.findByRole("region", { name: "Conversation" });
  await gearOf(view, user, "Expenses");
  await backOf(view, "Expenses");

  // Its Activity row, and back up from Activity by the Bot's name.
  await user.click(await view.findByRole("link", { name: /^Activity/ }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/bots/expenses/activity"),
  );
  await pressBack(view, user, "Expenses");

  expect(await backOf(view, "Expenses")).toEqual({
    label: "Weekly priorities",
    href: "/channel/c-1",
  });
});

test("the sidebar's gear on the Bot whose page is open keeps its way back", async () => {
  const { view, user } = drawAt("/channel/c-1");
  await view.findByRole("region", { name: "Conversation" });
  await gearOf(view, user, "Expenses");
  await backOf(view, "Expenses");

  await gearOf(view, user, "Expenses");
  expect((await backOf(view, "Expenses")).label).toBe("Weekly priorities");
});

test("from any other page, Back says that page's title, or Back when it has none", async () => {
  const titled = drawAt("/settings");
  await gearOf(titled.view, titled.user, "Expenses");
  expect(await backOf(titled.view, "Expenses")).toEqual({
    label: "Settings",
    href: "/settings",
  });
  cleanup();

  const untitled = drawAt("/unnamed");
  await gearOf(untitled.view, untitled.user, "Expenses");
  expect(await backOf(untitled.view, "Expenses")).toEqual({
    label: "Back",
    href: "/unnamed",
  });
});

test("a sheet that says its own title over a page gives the page its name back when it closes", async () => {
  const { view, user } = drawAt("/routines");
  await user.click(await view.findByRole("button", { name: "Open sheet" }));
  await user.click(await view.findByRole("button", { name: "Close sheet" }));
  await gearOf(view, user, "Expenses");
  expect((await backOf(view, "Expenses")).label).toBe("Routines");
});

test("opened with no way in of the app's, a pasted link or a new tab, Back is Bots", async () => {
  const { view, user, router } = drawAt("/bots/expenses");
  expect(await backOf(view, "Expenses")).toEqual({
    label: "Bots",
    href: "/bots",
  });
  await pressBack(view, user, "Bots");
  await waitFor(() => expect(router.state.location.pathname).toBe("/bots"));
});

test("a link to a Bot's page that remembers nothing gives it no way back", async () => {
  const { view, user } = drawAt("/settings");
  await user.click(await view.findByRole("link", { name: "Plain link" }));
  expect((await backOf(view, "Expenses")).label).toBe("Bots");
});

test("a reload keeps the way back, as the browser keeps the entry's state", async () => {
  window.history.replaceState(null, "", "/channel/c-1");
  const first = draw(createBrowserHistory());
  await first.view.findByRole("region", { name: "Conversation" });
  await gearOf(first.view, first.user, "Expenses");
  await backOf(first.view, "Expenses");
  cleanup();

  // The same entry, drawn again from what the browser kept.
  const reloaded = draw(createBrowserHistory());
  expect(reloaded.router.state.location.pathname).toBe("/bots/expenses");
  expect(await backOf(reloaded.view, "Expenses")).toEqual({
    label: "Weekly priorities",
    href: "/channel/c-1",
  });
});
