import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { openExploreBots } from "@/components/bot-settings/open-bot-settings";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import type { AgentProfile } from "@/lib/agents/queries";
import { queryClient } from "@/query-client";
import { answerBotsList, sentRequest } from "./bots-api";
import { CONVERSATIONS_PATH } from "./conversations-api";
import { panelViewsLoaded } from "./panel-views";
import { settleReactWork } from "./settle-react-work";

/**
 * EXPLORE BOTS' SEARCH COVERS EVERY KIND, AT EVERY WIDTH: the web app's /bots, in the new design's
 * side panel, finds a Bot by its name, a Bot's main chat and a subthread, in the design's groups
 * (Bots, then Conversations), at a computer's width and at a phone's. At a phone's width the list
 * had no search at all, and at a computer's the search found Bots alone, where main's Bots page
 * found the conversations too. What a search covers is one rule (shared/search-covers.ts); a main
 * chat whose Bot is listed above opens from that Bot's row, so it is listed once.
 */

// Opening the panel and typing through the real search.
setDefaultTimeout(15_000);

type Viewport = { width: number; height: number };
const DESKTOP: Viewport = { width: 1440, height: 900 };
const PHONE: Viewport = { width: 390, height: 844 };
const viewport = (size: Viewport) =>
  (
    window as unknown as {
      happyDOM: { setViewport: (size: Viewport) => void };
    }
  ).happyDOM.setViewport(size);

/*
 * happy-dom answers a media query list ("a, b") as never matching, where a browser matches it when
 * any of its queries does. The phone layout is such a list, so each query of a list is asked on its
 * own, as a browser reads it.
 */
let ownMatchMedia: typeof window.matchMedia | undefined;
function readMediaListsAsABrowserDoes() {
  const own = window.matchMedia.bind(window);
  ownMatchMedia = window.matchMedia;
  window.matchMedia = (query: string) => {
    const list = own(query);
    const each = query.split(",").map((one) => own(one.trim()));
    if (each.length < 2) return list;
    Object.defineProperty(list, "matches", {
      get: () => each.some((one) => one.matches),
    });
    return list;
  };
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/", ...DESKTOP });
  readMediaListsAsABrowserDoes();
});

const originalFetch = globalThis.fetch;
afterEach(async () => {
  cleanup();
  await settleReactWork();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  viewport(DESKTOP);
});

afterAll(async () => {
  await settleReactWork();
  if (ownMatchMedia) window.matchMedia = ownMatchMedia;
  GlobalRegistrator.unregister();
});

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  id: "growth",
  name: "Growth Analyst",
  title: "",
  roleDescription: "Signups, activation and retention",
  instructions: "",
  avatarSeed: "g",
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
};
const SALES: AgentProfile = {
  ...BOT,
  id: "sales",
  name: "Sales",
  roleDescription: "Opportunities, accounts and pipeline",
  avatarSeed: "s",
};

const conversation = (
  id: string,
  botId: string,
  extra: Record<string, unknown>,
) => ({
  id,
  name: botId === SALES.id ? SALES.name : BOT.name,
  botIds: [botId],
  threadId: `thread-${id}`,
  active: true,
  lastMessageAt: "2026-12-31T10:00:00.000Z",
  summary: null,
  opening: null,
  lastMessage: null,
  lastMessageBotId: null,
  createdAt: "2026-12-30T09:00:00.000Z",
  pinned: false,
  lastReadAt: null,
  canRename: true,
  task: false,
  work: [],
  ...extra,
});

/**
 * What the server's conversation search answers for "sales", by the conversations' own words: the
 * Sales Bot's main chat, Growth Analyst's main chat, whose last message holds the word, and a
 * subthread with Growth Analyst named for it.
 */
const FOUND = [
  conversation("main-sales", SALES.id, { main: true }),
  conversation("main-growth", BOT.id, {
    main: true,
    matchedMessage: {
      id: "message-7",
      text: "…the sales numbers for December",
      part: "last",
    },
  }),
  conversation("thread-pipeline", BOT.id, { summary: "Sales pipeline review" }),
];

/** The server: the Bots list and its search, and the conversations' search where it says it offers one. */
function serving() {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = sentRequest(input, init);
    const path = sent.path.split("?")[0];
    if (path === "/api/v2/organizations/default/deployment")
      return Response.json({
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        partialBotChanges: true,
        redesign: true,
        conversationSearchWords: true,
        conversationActivityMessageId: true,
      });
    const listed = answerBotsList(input, init, { visible: [BOT, SALES] });
    if (listed) return listed;
    if (path === CONVERSATIONS_PATH && sent.method === "GET") {
      const q = new URL(
        String(input),
        "http://openbot.invalid",
      ).searchParams.get("q");
      if (q) {
        asked.push(q);
        return Response.json({
          conversations: q.toLowerCase().includes("sales") ? FOUND : [],
          nextCursor: null,
        });
      }
      return Response.json({ conversations: [], nextCursor: null });
    }
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
  return asked;
}

function Opener() {
  const panel = useSidePanel();
  return (
    <button onClick={() => openExploreBots(panel)} type="button">
      Open Explore Bots
    </button>
  );
}

let shownRouter: {
  state: { location: { pathname: string; hash: string } };
} | null = null;

function draw() {
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <Opener />
          <SidePanelHost />
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  shownRouter = router;
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** The side panel: beside the page at a computer's width, a sheet over it at a phone's. */
const panelRole = () =>
  window.innerWidth <= PHONE.width ? "dialog" : "complementary";

async function searchFor(view: ReturnType<typeof render>, words: string) {
  // The panel's views load as the frame draws, before a person presses anything.
  await panelViewsLoaded();
  fireEvent.click(
    await view.findByRole("button", { name: "Open Explore Bots" }),
  );
  const explore = await view.findByRole(panelRole(), {
    name: "Explore Bots",
  });
  const box = await within(explore).findByRole("searchbox", {
    name: "Search Bots",
  });
  const person = userEvent.setup({ document: view.container.ownerDocument });
  await person.type(box, words);
  return explore;
}

for (const [width, size] of [
  ["a computer's", DESKTOP],
  ["a phone's", PHONE],
] as const)
  test(`at ${width} width, the search finds a Bot by name, a main chat and a subthread, each kind in its group`, async () => {
    viewport(size);
    serving();
    const view = draw();
    const explore = await searchFor(view, "sales");

    // Bots first: the Bot whose name holds the words. Every row that opens a page is a link.
    const bots = await within(explore).findByRole("region", { name: "Bots" });
    expect(within(bots).getByRole("link", { name: /^Sales/ })).toBeTruthy();

    // Then Conversations: another Bot's main chat, found by its words, and a subthread, each a
    // link to its own address, so a new tab or Copy link opens the same place.
    const conversations = await within(explore).findByRole("region", {
      name: "Conversations",
    });
    const growthMain = await within(conversations).findByRole("link", {
      name: /^Chat with Growth Analyst/,
    });
    expect(growthMain.getAttribute("href")).toBe(
      "/channel/main-growth#message-message-7",
    );
    expect(
      within(conversations)
        .getByRole("link", { name: /^Sales pipeline review/ })
        .getAttribute("href"),
    ).toBe("/channel/thread-pipeline");
    // The Sales Bot's own main chat opens from its row above: listed once.
    expect(
      within(conversations).queryByRole("link", { name: /^Chat with Sales/ }),
    ).toBeNull();
    const kinds = [
      ...conversations.querySelectorAll("[data-found-conversation]"),
    ].map((row) => row.getAttribute("data-found-conversation"));
    expect(kinds.sort()).toEqual(["main", "subthread"]);

    // A found main chat opens at the message the words were in, and the panel closes.
    fireEvent.click(growthMain);
    await waitFor(() =>
      expect(shownRouter?.state.location.pathname).toBe("/channel/main-growth"),
    );
    expect(shownRouter?.state.location.hash).toContain("message-7");
    expect(view.queryByRole(panelRole(), { name: "Explore Bots" })).toBeNull();
  });
