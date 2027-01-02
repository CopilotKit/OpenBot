/**
 * A MEMBER OF SOMEBODY ELSE'S GROUP NEVER READS THEIR BOT BY ID, AND A BOT THAT ISN'T FOUND NEVER
 * THROWS. FOUND ON STAGING (1.5, E2E 337): Jordan opened a group Avery owns, with Avery's General
 * Assistant in it, and the app asked for that Bot's state (`/bots/{id}/lifecycle`) and its main chat
 * (`/bots/{id}/main-conversation`). Both answered 404 BOT_NOT_FOUND, the state read was asked twice,
 * and the page threw "Couldn't find that Bot." uncaught.
 *
 * On the group screen's real route, inside the new design's frame, with the server answering as it
 * does: a Bot the person has no use of is not in their Bot list, and any read of it by id is refused.
 */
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
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { BotPausedNotice } from "@/components/bot-profile/pause-banner";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { useGoToNewBot } from "@/lib/bot-maker";
import { useRedesign } from "@/lib/deployment/queries";
import { useOpenMainChat } from "@/lib/main-chat/mutations";
import { deferred } from "@/lib/older-browsers";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as GroupRoute } from "@/routes/_authed/_app/group/$channelId";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

setDefaultTimeout(15_000);

const CHANNEL = "avery-group";
/** Avery's own General Assistant: in the group, not in Jordan's Bot list. */
const AVERYS_BOT = "agent_avery_general";
/** Jordan's own, the only Bot Jordan can use. */
const JORDANS_BOT = "agent_jordan_general";
const AVERY = {
  userId: "avery",
  email: "avery@example.test",
  name: "Avery Lane",
  creator: true,
};
const JORDAN = {
  userId: "jordan",
  email: "jordan@example.test",
  name: "Jordan Tester",
  creator: false,
};
const GROUP: GroupFixture = {
  bots: [{ id: AVERYS_BOT, name: "General Assistant" }],
  people: [AVERY, JORDAN],
  messages: [],
};

/** Every request the page made, as "METHOD path". */
const asked: string[] = [];
/** Every promise the page let fail with nobody catching it. */
const uncaught: unknown[] = [];
const noteUncaught = (reason: unknown) => uncaught.push(reason);
const originalFetch = globalThis.fetch;
let holdChat: (() => Promise<void>) | undefined;

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
  document.documentElement.dataset.redesign = "";
  setCurrentOrganization("default");
  process.on("unhandledRejection", noteUncaught);
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    asked.push(`${method} ${url.pathname}`);
    if (url.pathname.endsWith("/deployment"))
      return Response.json({
        edition: "team",
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        sharedConversations: true,
        mainConversations: true,
        redesign: true,
        botAdmin: true,
      });
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: JORDAN.userId, role: "user", email: JORDAN.email },
      });
    // Any Bot read by id that isn't Jordan's own is refused, as the server refuses it.
    const byId = /\/bots\/([^/]+)\//.exec(url.pathname)?.[1];
    if (byId === JORDANS_BOT && url.pathname.endsWith("/main-conversation")) {
      await holdChat?.();
      return problem(404, "Couldn't find that Bot.", "BOT_NOT_FOUND");
    }
    if (byId !== undefined && byId !== JORDANS_BOT && byId !== "read")
      return problem(404, "Couldn't find that Bot.", "BOT_NOT_FOUND");
    if (url.pathname === conversationPath(CHANNEL))
      return Response.json({
        conversation: {
          id: CHANNEL,
          name: "General Assistant",
          summary: "Launch plan",
          botIds: [AVERYS_BOT],
          threadId: "t",
          active: true,
          lastMessageAt: null,
          shared: true,
          audience: { private: true, shareable: false },
        },
      });
    const bots = answerBotsList(url, init, {
      visible: [
        {
          id: JORDANS_BOT,
          name: "General Assistant",
          avatarSeed: "jordan",
          mine: true,
        },
      ],
    });
    if (bots) return bots;
    const read = answerGroupRead(url, init, CHANNEL, GROUP);
    if (read) return read;
    const approvals = approvalInboxResponse(url.pathname, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (approvals) return approvals;
    if (method !== "GET") return new Response(null, { status: 204 });
    return Response.json({ detail: "Not served." }, { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  setCurrentOrganization("default");
  holdChat = undefined;
  goToNewBot = undefined;
  opener = undefined;
  queryClient.clear();
  asked.length = 0;
  uncaught.length = 0;
});
afterAll(async () => {
  await settleReactWork();
  process.off("unhandledRejection", noteUncaught);
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const rootRoute = createRootRoute({
  component: () => (
    <ShellProvider>
      <SidePanelProvider>
        <Outlet />
        <SidePanelHost />
      </SidePanelProvider>
    </ShellProvider>
  ),
});
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  component: Outlet,
});
const appRoute = createRoute({
  id: "/_app",
  getParentRoute: () => authedRoute,
  component: Outlet,
});
const groupRoute = GroupRoute.update({
  id: "/group/$channelId",
  path: "/group/$channelId",
  getParentRoute: () => appRoute,
} as Parameters<typeof GroupRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
});
const channelRoute = createRoute({
  path: "/channel/$channelId",
  getParentRoute: () => appRoute,
  component: () => null,
});

function routed(path: string) {
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        appRoute.addChildren([groupRoute, channelRoute]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const readsOf = (botId: string) =>
  asked.filter((line) => line.includes(`/bots/${botId}/`));

test("a member opening somebody else's group never reads that person's Bot by id, and nothing throws", async () => {
  const view = routed(`/group/${CHANNEL}`);
  await view.findByRole(
    "heading",
    { level: 1, name: "Launch plan" },
    { timeout: 5_000 },
  );
  await view.findByRole("button", { name: "2 people · 1 Bot" });
  await settleReactWork();
  expect(readsOf(AVERYS_BOT)).toEqual([]);
  expect(uncaught).toEqual([]);
});

test("a Bot read answered not found is asked once and draws nothing", async () => {
  // Jordan's own Bot, gone by the time its state is read (deleted in another tab).
  const gone = "agent_gone";
  queryClient.setQueryData(
    ["agents", "list", { hidden: false }],
    [{ id: gone, name: "Courier", avatarSeed: "gone", mine: true }],
  );
  const view = render(
    <QueryClientProvider client={queryClient}>
      <BotPausedNotice agentId={gone} />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(
      queryClient.getQueryState(["bot-lifecycle", "lifecycle", gone])?.status,
    ).toBe("error"),
  );
  await settleReactWork();
  // Not found is the answer: asked once, never again on its own.
  expect(readsOf(gone)).toHaveLength(1);
  expect(readsOf(gone)[0]).toEndWith(`/bots/${gone}/lifecycle`);
  expect(view.container.textContent).toBe("");
  expect(uncaught).toEqual([]);
});

/** The hook as a page holds it, inside the router. */
let opener: ReturnType<typeof useOpenMainChat> | undefined;
let goToNewBot: ReturnType<typeof useGoToNewBot> | undefined;
function HoldsOpener() {
  opener = useOpenMainChat();
  const go = useGoToNewBot();
  goToNewBot = useRedesign() ? go : undefined;
  return null;
}
const openerRoute = createRoute({
  path: "/opener",
  getParentRoute: () => appRoute,
  component: HoldsOpener,
});

const botRoute = createRoute({
  path: "/bots/$agentId",
  getParentRoute: () => appRoute,
  component: () => null,
});

function drawOpener() {
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        appRoute.addChildren([openerRoute, channelRoute, botRoute]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/opener"] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return router;
}

test("opening the chat of a Bot that isn't found keeps the refusal and throws nothing", async () => {
  const router = drawOpener();
  await waitFor(() => expect(opener).toBeDefined());
  // Pressed as every Back and Bot orb presses it: not awaited by anybody.
  await act(async () => {
    void opener?.open(AVERYS_BOT);
    await settleReactWork();
  });
  await settleReactWork();
  const reads = readsOf(AVERYS_BOT);
  expect(reads).toHaveLength(1);
  expect(reads[0]).toEndWith(`/bots/${AVERYS_BOT}/main-conversation`);
  await waitFor(() =>
    expect(opener?.error?.message).toBe("Couldn't find that Bot."),
  );
  expect(router.state.location.pathname).toBe("/opener");
  expect(uncaught).toEqual([]);
});

test.each(["stay", "leave", "leave and return"])(
  "New Bot falls back to its page only during the same visit (%s)",
  async (where) => {
    const router = drawOpener();
    await waitFor(() => expect(goToNewBot).toBeDefined());
    const started = deferred<void>();
    const reply = deferred<void>();
    holdChat = () => {
      started.resolve();
      return reply.promise;
    };
    await act(async () => {
      goToNewBot?.(JORDANS_BOT);
      await started.promise;
      if (where !== "stay") setCurrentOrganization("elsewhere");
      if (where === "leave and return") setCurrentOrganization("default");
      reply.resolve();
    });
    await settleReactWork();
    expect(readsOf(JORDANS_BOT)).toHaveLength(1);
    expect(router.state.location.pathname).toBe(
      where === "stay" ? `/bots/${JORDANS_BOT}` : "/opener",
    );
    expect(uncaught).toEqual([]);
  },
);

test("a New Bot callback deferred until the sheet closes cannot run in another organization", async () => {
  const router = drawOpener();
  await waitFor(() => expect(goToNewBot).toBeDefined());
  const finished = goToNewBot;
  await act(async () => {
    setCurrentOrganization("elsewhere");
    finished?.(JORDANS_BOT);
  });
  await settleReactWork();
  expect(readsOf(JORDANS_BOT)).toHaveLength(0);
  expect(router.state.location.pathname).toBe("/opener");
  expect(uncaught).toEqual([]);
});
