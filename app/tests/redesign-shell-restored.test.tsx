import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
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
import { RailFooter } from "@/components/redesign-shell/bot-rail/rail-footer";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ChannelSummary } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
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
 * WHAT THE NEW DESIGN'S FRAME DROPPED, BACK: a conversation or a Bot opens in a new tab, the list's
 * edge is dragged to resize it, and OpenBot Desktop's account menu offers Connect to an OpenBot.
 *
 * FOUND IN THE 1.5 SWEEP of what the new design left out. The list's rows and the rail's Bots were
 * buttons, so Cmd-click, Ctrl-click, a middle click, "Open link in new tab" and "Copy link" did
 * nothing, where today's sidebar drew links. The list had one width, where today's sidebar's edge
 * is dragged and remembered. The account menu of OpenBot Desktop with OpenBot on this computer
 * lost Connect to an OpenBot, which today's menu offers in Sign out's place.
 *
 * The real frame (`RedesignFrame`: the rail and the list) and the rail's foot, on a real router and
 * query client, against OpenBot's own API shapes. Checked by role, address and what is remembered.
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

function serve() {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1");
      const path = url.pathname;
      const method = (init?.method ?? "GET").toUpperCase();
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
      const detail = path.match(/\/conversations\/([^/?]+)$/);
      if (detail && method === "GET") {
        const id = decodeURIComponent(detail[1] ?? "");
        const found = [MAIN_SALES, NEWS].find((row) => row.id === id);
        if (!found) return problem(404, "Couldn't find that conversation.");
        return Response.json({ conversation: conversationOf(found) });
      }
      if (method === "GET" && path === CONVERSATIONS_PATH) {
        const botId = url.searchParams.get("botId");
        return Response.json(
          conversationPage(
            [MAIN_SALES, NEWS].filter((row) =>
              botId ? row.agentIds.includes(botId) : true,
            ),
          ),
        );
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
        component: () => <p>Conversation</p>,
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

/** What a browser was left to open: the address of a click the page let through. */
let opened: string[] = [];

/** The list's row for a conversation, once drawn. */
const rowOf = (id: string) =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      `[data-topic][data-ref="${id}"]`,
    );
    if (!found) throw new Error("no row yet");
    return found;
  });

const pathOf = (href: string | null) =>
  href === null ? null : new URL(href, "http://127.0.0.1").pathname;

/**
 * happy-dom lays nothing out, so the list's virtual rows would draw none, and the list's column is
 * no width: each gets the size a desktop window gives it (310px: the design's list in a 1440px
 * window), as in home-keeps-its-list.test.tsx.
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
        if (this.id === "topicList" || this.id === "chatListRail") return size;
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
let unwatch = () => {};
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
  unwatch();
  unwatch = () => {};
  opened = [];
  localStorage.clear();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  await settleReactWork();
});

afterAll(async () => {
  unsize();
  setCurrentOrganization(originalOrganization);
  await GlobalRegistrator.unregister();
});

/**
 * A browser's own handling of a link's click, which comes after the page's: the address of each
 * click the page let through to it (a Cmd-click opens that in a new tab). Each is then stopped, so
 * happy-dom does not go to it in place of a browser.
 */
function watchOpens(): () => void {
  const left = (event: MouseEvent) => {
    const link = (event.target as Element | null)?.closest("a[href]");
    if (link && !event.defaultPrevented)
      opened.push(pathOf(link.getAttribute("href")) ?? "");
    event.preventDefault();
  };
  document.addEventListener("click", left);
  return () => document.removeEventListener("click", left);
}

test("a conversation and a Bot are links to their pages: a click opens them here, Cmd- or Ctrl-click leaves them to the browser's new tab", async () => {
  serve();
  unwatch = watchOpens();
  const view = renderAt(`/channel/${MAIN_SALES.id}`);

  // The list's row is a link to the conversation's address.
  const row = await rowOf(NEWS.id);
  expect(row.tagName).toBe("A");
  expect(pathOf(row.getAttribute("href"))).toBe(`/channel/${NEWS.id}`);

  // The rail's Bot, and the list's "Chat with" row, are links to the Bot.
  const writer = await waitFor(() => {
    const found = document.getElementById(`rail-bot-${WRITER.id}`);
    if (!found) throw new Error("no rail Bot yet");
    return found;
  });
  expect(writer.tagName).toBe("A");
  expect(pathOf(writer.getAttribute("href"))).toBe(`/bots/${WRITER.id}`);
  const chatWith = await waitFor(() => {
    const found = document.getElementById("botConversation");
    if (!found) throw new Error("no Chat with row yet");
    return found;
  });
  expect(chatWith.tagName).toBe("A");
  expect(pathOf(chatWith.getAttribute("href"))).toMatch(
    new RegExp(`^/(bots/${SALES.id}|channel/${MAIN_SALES.id})$`),
  );

  // Cmd-click and Ctrl-click: this tab stays, and the browser is left to open the address.
  fireEvent.click(row, { metaKey: true });
  fireEvent.click(writer, { ctrlKey: true });
  expect(view.router.state.location.pathname).toBe(`/channel/${MAIN_SALES.id}`);
  expect(opened).toEqual([`/channel/${NEWS.id}`, `/bots/${WRITER.id}`]);

  // One click opens it here, as before.
  await view.user.click(row);
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe(`/channel/${NEWS.id}`),
  );
  await view.user.click(writer);
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe(
      `/channel/main-${WRITER.id}`,
    ),
  );
  // Known now, the Bot's link is its main chat's own address.
  await waitFor(() =>
    expect(pathOf(writer.getAttribute("href"))).toBe(
      `/channel/main-${WRITER.id}`,
    ),
  );
  expect(opened).toHaveLength(2);
});

test("the list's edge resizes it, with the arrow keys or a drag, and the width is remembered; a click goes back to the design's", async () => {
  serve();
  const view = renderAt(`/channel/${MAIN_SALES.id}`);
  await rowOf(NEWS.id);
  const frame = () => document.querySelector<HTMLElement>(".redesign-shell");
  const drawn = () => frame()?.style.getPropertyValue("--shell-list") ?? "";
  // Until it is dragged, the design's width.
  expect(drawn()).toBe("");

  const grip = view.getByRole("button", { name: "Toggle wider list" });
  expect(grip.getAttribute("aria-controls")).toBe("shell-subthreads");
  grip.focus();
  await view.user.keyboard("{ArrowRight}");
  expect(drawn()).toBe("clamp(256px, 342px, 40vw)");
  cleanup();

  // Opened again, the list keeps the width it was given.
  serve();
  const again = renderAt(`/channel/${MAIN_SALES.id}`);
  await rowOf(NEWS.id);
  expect(drawn()).toBe("clamp(256px, 342px, 40vw)");
  const edge = again.getByRole("button", { name: "Toggle wider list" });
  edge.focus();
  await again.user.keyboard("{ArrowLeft}");
  expect(drawn()).toBe("clamp(256px, 278px, 40vw)");
  // A click: back to the design's own width, and nothing kept.
  await again.user.click(edge);
  expect(drawn()).toBe("");
  // Clicked again: the widest list, today's widest sidebar, held to 40% of the window by CSS.
  await again.user.click(edge);
  expect(drawn()).toBe("clamp(256px, 480px, 40vw)");
});

test("in OpenBot Desktop with OpenBot on this computer, the account menu offers Connect to an OpenBot in Sign out's place", async () => {
  const shown = async (desktop: "local" | "connected" | "browser") => {
    if (desktop !== "browser")
      (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
        transformCallback: () => 0,
        invoke: async (command: string) => {
          if (command.endsWith("connection"))
            return desktop === "connected"
              ? { mode: "connected", address: "https://openbot.example" }
              : { mode: "local", address: null };
          throw `command ${command} not found`;
        },
      };
    globalThis.fetch = Object.assign(async () => problem(404, "Not here."), {
      preconnect: originalFetch.preconnect,
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    // OpenBot on this computer: nobody signs in, so no Sign out.
    client.setQueryDefaults(deploymentKeys.capabilities(), {
      staleTime: Number.POSITIVE_INFINITY,
    });
    client.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: true,
      edition: "personal",
    });
    const router = createRouter({
      routeTree: createRootRoute({ component: RailFooter }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const view = render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.click(
      await waitFor(() => {
        const found = document.getElementById("railAccount");
        if (!found) throw new Error("no account button yet");
        return found;
      }),
    );
    const menu = await view.findByRole("menu");
    await within(menu).findByRole("menuitem", { name: "Account access" });
    const item =
      desktop === "local"
        ? await within(menu).findByRole("menuitem", {
            name: "Connect to an OpenBot",
          })
        : await settleReactWork().then(() =>
            within(menu).queryByRole("menuitem", {
              name: "Connect to an OpenBot",
            }),
          );
    const href = item?.getAttribute("href") ?? null;
    cleanup();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    return href;
  };
  // Opens Settings, This computer, at Connection.
  expect(await shown("local")).toBe("/settings/computer#connection");
  expect(await shown("connected")).toBeNull();
  expect(await shown("browser")).toBeNull();
});
