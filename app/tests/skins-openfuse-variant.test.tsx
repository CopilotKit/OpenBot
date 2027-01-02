import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ChannelSummary } from "@/lib/channels/queries";
import { appConfig } from "@/lib/generated/application-config";
import { forgetChosenBots } from "@/skins/openfuse/chosen-bot";
import { setFuseSheet } from "@/skins/openfuse/sheet-store";
import { useActiveSkin } from "@/skins/registry";
import { setSkin } from "@/skins/store";
import { ME_PATH, meBody, PREFERENCES_PATH } from "./accounts-api";
import { DEPLOYMENT_PATH } from "./admin-settings-api";
import { answerBotAttention, answerBotsList, attentionOf } from "./bots-api";
import {
  CONVERSATIONS_PATH,
  conversationOf,
  conversationPage,
  ORGANIZATION_PATH,
  problem,
} from "./conversations-api";

/*
 * OpenFuse as a variant of the new design's frame: the real frame (`RedesignFrame`) with the skin
 * chosen, on a real router and query client, against OpenBot's own API shapes. What is checked is
 * what a person sees and can reach, by role, name and address, and that the skin opens no live
 * connection of its own (today's OpenFuse frame opened the roster's socket itself).
 */

const PRODUCT = appConfig.brand.productName;
const TASK_LIST_PATH = `${ORGANIZATION_PATH}/people/me/task-list`;

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

const originalFetch = globalThis.fetch;
const originalSocket = globalThis.WebSocket;
const originalEventSource = globalThis.EventSource;

afterEach(() => {
  cleanup();
  setFuseSheet(null);
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalSocket;
  globalThis.EventSource = originalEventSource;
  window.localStorage.clear();
  forgetChosenBots();
  setSkin("openbot");
});

const earlier = new Date(Date.now() - 3_600_000).toISOString();

function agent(
  overrides: Partial<AgentProfile> & { id: string },
): AgentProfile {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    avatarSeed: overrides.id,
    builtIn: true,
    canManage: true,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    hidden: false,
    pinned: false,
    mine: true,
    name: overrides.id,
    roleDescription: "",
    systemOwned: false,
    title: "",
    visibility: "private",
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    ...overrides,
  };
}

function channel(
  overrides: Partial<ChannelSummary> & { id: string; agentIds: string[] },
): ChannelSummary {
  return {
    name: "Conversation",
    threadId: `thread-${overrides.id}`,
    active: true,
    lastMessageAt: earlier,
    summary: null,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: earlier,
    pinned: false,
    lastReadAt: earlier,
    ...overrides,
  };
}

const scout = agent({ id: "scout", name: "Scout", title: "Research" });
// OpenBot's default Bot: `defaultAgentProfile` prefers the picked harness over list order.
const fuse = agent({
  id: "picked-harness",
  packageBotId: "picked-harness",
  name: "Fuse",
  title: "Your helper",
  finish: "teal",
});

const channels = [
  channel({ id: "c-fuse", agentIds: [fuse.id], name: "Fuse" }),
  channel({ id: "c-scout", agentIds: [scout.id], name: "Scout" }),
];

type Call = { method: string; path: string };

/** What opened a live connection: a socket or an event stream. */
const opened: string[] = [];

function serve(options: { forReview?: number } = {}) {
  const calls: Call[] = [];
  opened.length = 0;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      calls.push({ method, path });
      const bots = answerBotsList(input, init, {
        visible: [scout, fuse],
        pageSize: 50,
      });
      if (bots) return bots;
      const waiting = answerBotAttention(input, init, {
        bots: [
          attentionOf(fuse.id, fuse.name, { approvals: 1 }),
          attentionOf(scout.id, scout.name),
        ],
      });
      if (waiting) return waiting;
      // The server's one main chat with a Bot, opened (or started) on request.
      const main = path.match(/\/bots\/([^/]+)\/main-conversation$/);
      if (main && method === "POST") {
        const found = channels.find((row) => row.agentIds[0] === main[1]);
        return found
          ? Response.json({
              conversation: conversationOf(found),
              created: false,
            })
          : problem(404, "Couldn't find that Bot.");
      }
      if (path.startsWith(TASK_LIST_PATH))
        return Response.json({
          entries: [],
          counts: {
            needsYou: options.forReview ?? 0,
            beingHandled: 0,
            done: 0,
            now: 0,
          },
          unavailable: [],
          nextCursor: null,
        });
      const detail = path.match(/\/conversations\/([^/?]+)$/);
      if (detail) {
        const found = channels.find((row) => row.id === detail[1]);
        return found
          ? Response.json({ conversation: conversationOf(found) })
          : problem(404, "Couldn't find that conversation.");
      }
      if (path.startsWith(CONVERSATIONS_PATH))
        return Response.json(conversationPage(channels));
      if (path === ME_PATH)
        return Response.json(
          meBody({
            user: {
              id: "u-1",
              email: "alex@example.com",
              name: "Alex Rivera",
              role: "admin",
              onboarding: null,
            },
          }),
        );
      if (path === DEPLOYMENT_PATH) return Response.json({ redesign: true });
      if (path === PREFERENCES_PATH) return Response.json({});
      return problem(404, "Not here.");
    },
    { preconnect: originalFetch.preconnect },
  );
  globalThis.WebSocket = class {
    constructor(url: string) {
      opened.push(`socket ${url}`);
    }
    close() {}
  } as unknown as typeof WebSocket;
  globalThis.EventSource = class {
    constructor(url: string) {
      opened.push(`stream ${url}`);
    }
    close() {}
  } as unknown as typeof EventSource;
  return calls;
}

/** The page under the frame, stood in for by its address. */
function Page() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  return <p data-testid="page">OpenBot page {pathname}</p>;
}

function renderAt(path: string) {
  setSkin("openfuse");
  const root = createRootRoute({ component: RedesignFrame });
  const skinScreen = createRoute({
    getParentRoute: () => root,
    path: "/s/$screen",
    component: function SkinScreen() {
      // The same lookup `/s/$screen` makes for the active skin.
      const { screen: key } = skinScreen.useParams();
      const Screen = useActiveSkin().screens?.[key];
      return Screen ? <Screen /> : <Page />;
    },
  });
  const routes = [
    "/",
    "/channel/$channelId",
    "/channel/new",
    "/inbox",
    "/connections",
    "/settings",
  ].map((at) =>
    createRoute({ getParentRoute: () => root, path: at, component: Page }),
  );
  const anything = createRoute({
    getParentRoute: () => root,
    path: "$",
    component: Page,
  });
  const router = createRouter({
    routeTree: root.addChildren([skinScreen, ...routes, anything]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const page = () => within(document.body);
const shell = () => document.querySelector(".redesign-shell");

describe("OpenFuse in the new design's frame", () => {
  test("draws its header and tab pill in place of the rails, and opens no connection", async () => {
    serve({ forReview: 2 });
    renderAt("/s/goals");
    // The centre Bot, with what it waits on the person for.
    expect(
      await page().findByRole("button", {
        name: /^Fuse, Ready to review · 1 approval\. Switch Bot$/,
      }),
    ).toBeTruthy();
    // The frame knows the skin, and the rails are gone: no Bot rail, no subthread list.
    expect(shell()?.getAttribute("data-skin-variant")).toBe("openfuse");
    expect(shell()?.getAttribute("data-rails")).toBe("closed");
    expect(page().queryByRole("navigation", { name: "Bots" })).toBeNull();
    // The bell is Inbox, with what is for review.
    const bell = await page().findByRole("link", {
      name: "Inbox, 2 for review",
    });
    expect(bell.getAttribute("href")).toBe("/inbox");
    // The menu's dot: something waits on the person.
    expect(page().getByRole("img", { name: "1 thing needs you" })).toBeTruthy();
    // The five tabs.
    const tabs = within(page().getByRole("navigation", { name: PRODUCT }));
    expect(tabs.getByRole("button", { name: "Chat" })).toBeTruthy();
    expect(
      tabs.getByRole("link", { name: "Activity" }).getAttribute("href"),
    ).toBe("/s/activity");
    expect(tabs.getByRole("link", { name: "Ideas" }).getAttribute("href")).toBe(
      "/s/ideas",
    );
    expect(
      tabs.getByRole("link", { name: "Routines" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(
      tabs.getByRole("link", { name: "Connectors" }).getAttribute("href"),
    ).toBe("/connections");
    // The skin's own screen draws the centre Bot's sections under OpenFuse's title.
    expect(page().getByRole("heading", { name: "Routines" })).toBeTruthy();
    expect(opened).toEqual([]);
  });

  test.each([
    ["/s/activity", "column"],
    ["/connections", "column"],
    ["/channel/c-fuse", "column"],
    ["/channel/c-fuse?watch=true", "page"],
    ["/channel/c-fuse?settings=true", "page"],
    ["/bots/scout/setup", "page"],
    ["/routines", "page"],
  ])("%s is drawn at the %s width", async (path, width) => {
    serve();
    renderAt(path);
    await page().findByRole("navigation", { name: PRODUCT });
    expect(shell()?.getAttribute("data-skin-column")).toBe(width);
  });

  test("Chat opens the centre Bot's main chat, the server's one", async () => {
    const calls = serve();
    const router = renderAt("/s/ideas");
    const tabs = within(
      await page().findByRole("navigation", { name: PRODUCT }),
    );
    await page().findByRole("button", { name: /^Fuse, / });
    fireEvent.click(tabs.getByRole("button", { name: "Chat" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/channel/c-fuse"),
    );
    expect(calls).toContainEqual({
      method: "POST",
      path: `${ORGANIZATION_PATH}/bots/${fuse.id}/main-conversation`,
    });
    // On a conversation, Chat is the tab it is on.
    await waitFor(() =>
      expect(
        tabs.getByRole("button", { name: "Chat" }).getAttribute("aria-current"),
      ).toBe("page"),
    );
  });

  test("talking to a Bot puts it at the centre", async () => {
    serve();
    renderAt("/channel/c-scout");
    expect(
      await page().findByRole("button", { name: /^Scout, .*Switch Bot$/ }),
    ).toBeTruthy();
  });

  test("the Bots sheet chooses the centre Bot", async () => {
    serve();
    renderAt("/s/activity");
    fireEvent.click(await page().findByRole("button", { name: /Switch Bot$/ }));
    const sheet = within(await page().findByRole("dialog"));
    fireEvent.click(await sheet.findByRole("button", { name: /^Scout/ }));
    expect(
      await page().findByRole("button", { name: /^Scout, .*Switch Bot$/ }),
    ).toBeTruthy();
  });

  test("the menu reaches the centre Bot's subthreads, Inbox and OpenBot's navigation", async () => {
    serve({ forReview: 1 });
    const router = renderAt("/s/activity");
    fireEvent.click(
      await page().findByRole("button", {
        name: "Open conversations and menu",
      }),
    );
    const menu = within(await page().findByRole("dialog"));
    expect(menu.getByRole("heading", { name: PRODUCT })).toBeTruthy();
    expect(
      (await menu.findByRole("link", { name: /^Settings$/ })).getAttribute(
        "href",
      ),
    ).toBe("/settings");
    expect(
      menu
        .getByRole("link", { name: "Inbox, 1 for review" })
        .getAttribute("href"),
    ).toBe("/inbox");
    expect(
      menu.getByRole("link", { name: /^New chat$/ }).getAttribute("href"),
    ).toBe("/channel/new?agent=picked-harness");
    // Subthreads is the new design's own list, in its side panel, on the centre Bot.
    fireEvent.click(menu.getByRole("button", { name: /^Subthreads/ }));
    await waitFor(() =>
      expect(document.getElementById("phoneSubthreads")).not.toBeNull(),
    );
    expect(router.state.location.pathname).toBe("/s/activity");
  });
});
