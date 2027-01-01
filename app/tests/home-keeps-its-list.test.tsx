import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MainChatHeading } from "@/components/main-chat/main-chat-heading";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import {
  type AgentChannel,
  type ChannelSummary,
  channelQueryOptions,
} from "@/lib/channels/queries";
import { withEventTitle } from "@/lib/channels/use-channel-events";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { Route as NewSubthreadRoute } from "@/routes/_authed/_app/new-subthread";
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
import { settleReactWork } from "./settle-react-work";

/*
 * HOME KEEPS ITS LIST, AND EVERY SUBTHREAD IS HEADED BY THE NAME ITS ROW SHOWS.
 *
 * FOUND ON STAGING (2026-12-31, the 1.5 walk): New Subthread from Home opened a draft with Home no
 * longer chosen in the rail and no Bot pill in its box, and opening any row of Home's list moved the
 * list and the rail to that row's Bot. The design's rail marks the list in use: "keep Home selected
 * as long as the user stays in that global list", and "Home → New Subthread: choose the recipient
 * explicitly; retain global scope through the first send". A subthread a Bot started was headed "New
 * subthread" on a desktop while its row named it by its subject.
 *
 * The real frame (`RedesignFrame`: the rail and the list) and the real draft page, on a real router
 * and query client, against OpenBot's own API shapes. Checked by role, aria-current and address.
 */

const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
const earlier = "2026-12-31T11:00:00.000Z";

function agent(id: string, name: string): AgentProfile {
  return {
    id,
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    avatarSeed: id,
    builtIn: false,
    canManage: true,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    hidden: false,
    pinned: false,
    mine: true,
    name,
    roleDescription: "",
    systemOwned: false,
    title: "",
    visibility: "private",
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
  };
}

const SALES = agent("bot_sales", "Sales");
const WRITER = agent("bot_writer", "Writer");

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
    driver: "person",
    ...overrides,
  };
}

const MAIN_SALES = channel({
  id: "main-bot_sales",
  agentIds: [SALES.id],
  main: true,
});
const NEWS = channel({
  id: "sales_news",
  agentIds: [SALES.id],
  summary: "Check the latest news",
  originConversationId: MAIN_SALES.id,
});
/*
 * A subthread Sales started: named by its subject once the Bot had named it, which every list it is
 * on shows. It was read by its id before that, so its read carries no name. A task's thread is on no
 * roster page (the server lists it under its Bot), as today.
 */
const DOORS = channel({
  id: "doors",
  agentIds: [SALES.id],
  summary: "Check tonight's doors time",
  originConversationId: MAIN_SALES.id,
  driver: "bot",
  task: true,
});

type Write = { path: string; body: Record<string, unknown> };

function serve(): Write[] {
  const writes: Write[] = [];
  const made = new Map<string, ChannelSummary>();
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1");
      const path = url.pathname;
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (method === "POST" && path.startsWith("/api/v2/"))
        writes.push({ path, body });
      const bots = answerBotsList(input, init, { visible: [SALES, WRITER] });
      if (bots) return bots;
      const waiting = answerBotAttention(input, init, {
        bots: [
          attentionOf(SALES.id, "Sales"),
          attentionOf(WRITER.id, "Writer"),
        ],
      });
      if (waiting) return waiting;
      if (path === DEPLOYMENT_PATH)
        return Response.json({
          edition: "team",
          redesign: true,
          mainConversations: true,
          personalOrder: false,
        });
      if (path === ME_PATH)
        return Response.json(
          meBody({
            user: {
              id: "riley",
              email: "riley@example.test",
              name: "Riley",
              role: "user",
              onboarding: null,
            },
          }),
        );
      if (path === PREFERENCES_PATH) return Response.json({});
      const main = path.match(/\/bots\/([^/]+)\/main-conversation$/);
      if (main && method === "POST")
        return Response.json({
          conversation: conversationOf(
            channel({
              id: `main-${main[1]}`,
              agentIds: [main[1] ?? ""],
              main: true,
            }),
          ),
          created: false,
        });
      const sub = path.match(/\/conversations\/main-([^/]+)\/subthreads$/);
      if (sub && method === "POST") {
        const one = channel({
          id: "sub-1",
          agentIds: [sub[1] ?? ""],
          originConversationId: `main-${sub[1]}`,
        });
        made.set(one.id, one);
        return Response.json(
          { conversation: conversationOf(one) },
          { status: 201 },
        );
      }
      if (path.endsWith("/messages") && method === "POST")
        return Response.json({ id: body.id, queued: true }, { status: 202 });
      const detail = path.match(/\/conversations\/([^/?]+)$/);
      if (detail && method === "GET") {
        const id = decodeURIComponent(detail[1] ?? "");
        const found =
          [MAIN_SALES, NEWS, DOORS].find((row) => row.id === id) ??
          made.get(id);
        if (!found) return problem(404, "Couldn't find that conversation.");
        // Read before its Bot named it: no name on the read.
        const read =
          found.id === DOORS.id ? { ...found, summary: null } : found;
        return Response.json({ conversation: conversationOf(read) });
      }
      if (method === "GET" && path === CONVERSATIONS_PATH) {
        const botId = url.searchParams.get("botId");
        const rows = [MAIN_SALES, NEWS, DOORS].filter((row) =>
          botId ? row.agentIds.includes(botId) : !row.task,
        );
        return Response.json(conversationPage(rows));
      }
      if (path.startsWith(`${ORGANIZATION_PATH}/people/me/task-list`))
        return Response.json({
          entries: [],
          counts: { needsYou: 0, beingHandled: 0, done: 0, now: 0 },
          unavailable: [],
          nextCursor: null,
        });
      if (path.startsWith(`${ORGANIZATION_PATH}/tasks`))
        return Response.json({ tasks: [], nextCursor: null });
      return problem(404, "Not here.");
    },
    { preconnect: originalFetch.preconnect },
  );
  return writes;
}

/** A conversation under the frame: the heading a main chat or a subthread has, as the page's. */
function Conversation() {
  const channelId = useParams({
    strict: false,
    select: (params) => (params as { channelId?: string }).channelId ?? "",
  });
  const read = useQuery(channelQueryOptions(channelId)).data;
  const bots = useQuery(agentListQueryOptions()).data;
  const bot = bots?.find((one) => one.id === read?.agentIds[0]);
  if (!read || !bot) return null;
  return (
    <div data-slot="conversation-header">
      <MainChatHeading
        bot={{
          id: bot.id,
          name: bot.name,
          seed: bot.avatarSeed,
          finish: bot.finish ?? null,
        }}
        channel={read}
      />
    </div>
  );
}

function renderAt(entry: string) {
  const root = createRootRoute({ component: RedesignFrame });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => <p>Home</p>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/channel/$channelId",
        component: Conversation,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/new-subthread",
        validateSearch: NewSubthreadRoute.options.validateSearch,
        component: NewSubthreadRoute.options.component,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "$",
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return Object.assign(view, {
    router,
    user: userEvent.setup({ document: view.container.ownerDocument }),
  });
}

/** What the rail marks as the list in use: Home, or a Bot's orb. */
const homeCurrent = () =>
  within(document.body)
    .getByRole("link", { name: "Home" })
    .getAttribute("aria-current");
const orbCurrent = (botId: string) =>
  document.getElementById(`rail-bot-${botId}`)?.getAttribute("aria-current") ??
  null;
/** A Bot's list starts with its main chat ("Chat with {Bot}"); Home's has none. */
const inBotList = () => document.getElementById("botConversation") !== null;

/**
 * happy-dom lays nothing out, so the list's virtual rows would draw none: its scroller gets the
 * size a desktop window gives it, as in coordinator-in-no-list.test.tsx.
 */
function sizeTheList(): () => void {
  const proto = HTMLElement.prototype;
  const saved = {
    offsetHeight: Object.getOwnPropertyDescriptor(proto, "offsetHeight"),
    offsetWidth: Object.getOwnPropertyDescriptor(proto, "offsetWidth"),
  };
  const sized = (name: "offsetHeight" | "offsetWidth", size: number) => {
    const own = saved[name];
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLElement) {
        if (this.id === "topicList") return size;
        return own?.get?.call(this) ?? 0;
      },
    });
  };
  sized("offsetHeight", 900);
  sized("offsetWidth", 310);
  return () => {
    for (const [name, own] of Object.entries(saved))
      if (own) Object.defineProperty(proto, name, own);
      else Reflect.deleteProperty(proto, name);
  };
}

const originalFetch = globalThis.fetch;
let unsize = () => {};
let originalOrganization: string | undefined;

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://127.0.0.1/",
    width: 1440,
    height: 900,
  });
  Range.prototype.getBoundingClientRect = () => new DOMRect(8, 8, 1, 16);
  unsize = sizeTheList();
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(HERE);
});

afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  localStorage.clear();
  await settleReactWork();
});

afterAll(async () => {
  unsize();
  setCurrentOrganization(originalOrganization);
  await GlobalRegistrator.unregister();
});

test("a Home row and New Subthread from Home keep Home chosen and its list; a link opens in its Bot's list", async () => {
  const writes = serve();
  const view = renderAt("/");
  await waitFor(() => expect(homeCurrent()).toBe("page"));

  // A row of Home's list: its page is its Bot's, the list and the rail stay Home's.
  const row = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      `button[data-topic][data-ref="${NEWS.id}"]`,
    );
    if (!found) throw new Error("no row yet");
    return found;
  });
  await view.user.click(row);
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe(`/channel/${NEWS.id}`),
  );
  await view.findByRole("link", { name: "Back to Sales" });
  expect(homeCurrent()).toBe("page");
  expect(orbCurrent(SALES.id)).toBeNull();
  expect(inBotList()).toBe(false);
  expect(
    document
      .querySelector(`button[data-topic][data-ref="${NEWS.id}"]`)
      ?.getAttribute("aria-current"),
  ).toBe("page");

  // New Subthread on Home asks which Bot first, as the design's Home does.
  await view.user.click(view.getByRole("button", { name: "New Subthread" }));
  const chooser = await view.findByRole("dialog", { name: "New Subthread" });
  await view.user.click(
    within(chooser).getByRole("button", { name: "Writer" }),
  );
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/new-subthread"),
  );
  expect(view.router.state.location.search).toEqual({ agent: WRITER.id });
  // The draft is Writer's, with Writer's pill in its box; Home stays chosen, with the draft's row.
  await view.findByRole("combobox", { name: "Send to Writer, choose a Bot" });
  expect(view.getByRole("textbox", { name: "Message Writer" })).toBeTruthy();
  expect(homeCurrent()).toBe("page");
  expect(orbCurrent(WRITER.id)).toBeNull();
  expect(inBotList()).toBe(false);
  const draftRow = document.querySelector("[data-draft] button");
  expect(draftRow?.getAttribute("aria-current")).toBe("page");
  // Nothing is made until the first send.
  expect(writes).toEqual([]);

  // Its first send makes the subthread and opens it, still in Home's list.
  await view.user.type(
    view.getByRole("textbox", { name: "Message Writer" }),
    "outline the launch",
  );
  await view.user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/channel/sub-1"),
  );
  await view.findByRole("link", { name: "Back to Writer" });
  expect(homeCurrent()).toBe("page");
  expect(orbCurrent(WRITER.id)).toBeNull();
  expect(inBotList()).toBe(false);
  cleanup();

  // The same subthread opened at its address, from nowhere: its Bot's list, its Bot chosen.
  serve();
  renderAt(`/channel/${NEWS.id}`);
  await waitFor(() => expect(orbCurrent(SALES.id)).toBe("page"));
  expect(homeCurrent()).toBeNull();
  await waitFor(() => expect(inBotList()).toBe(true));
});

test("a subthread a Bot started is headed by the subject its row shows, on every read", async () => {
  serve();
  const view = renderAt(`/channel/${DOORS.id}`);
  // Its read carries no name yet; its Bot's list names it. The heading says what the row says.
  const heading = await view.findByRole("heading", {
    level: 1,
    name: "Check tonight's doors time",
  });
  expect(heading.id).toBe("pageHeading");
  expect(view.queryByRole("heading", { name: "New subthread" })).toBeNull();

  // Named while it is open: the name reaches its read too, as it reaches every list.
  const read = { ...DOORS, summary: null } as AgentChannel;
  expect(withEventTitle(read, { summary: "Doors at eight" }).summary).toBe(
    "Doors at eight",
  );
  expect(withEventTitle(read, { opening: "When do doors open?" }).opening).toBe(
    "When do doors open?",
  );
  // An event about something else leaves the read as it was.
  expect(withEventTitle(read, {})).toBe(read);
});
