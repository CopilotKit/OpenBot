import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { takeFailedStart } from "@/lib/channels/pending-start";
import { queryClient as appQueryClient } from "@/query-client";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { CONVERSATIONS_PATH, problem } from "./conversations-api";
import { drawHomeWithoutSidebarToggle } from "./home-fallback-routing.fixture";

// The whole of Home, twice mounted per test: past bun's 5 s on a loaded machine.
setDefaultTimeout(15_000);

/**
 * A FIRST MESSAGE FROM HOME THAT WASN'T SENT IS SAID AS EVERY SEND THAT FAILED IS, AND TRY AGAIN MAKES
 * ITS CONVERSATION ONCE.
 *
 * Home starts a conversation behind a placeholder; a start that failed came back to Home as red text
 * under the box, with nothing to press, where a conversation, a group and New conversation say it as
 * the app's notice ("How the turn ended") with Try again. And each press of Send made the conversation
 * under a new once-only key, so when the server made it and its answer was lost on the way back, Try
 * again made a second conversation with the same first message.
 *
 * The real Home page and its start, with the server answered at the HTTP boundary as it answers:
 * createConversation returns the first result again for a request with the same `Idempotency-Key`.
 */
await drawHomeWithoutSidebarToggle();

beforeAll(() => {
  GlobalRegistrator.register();
  // prompt-area positions its skill menu at a caret with a non-empty box.
  Range.prototype.getBoundingClientRect = () => new DOMRect(8, 8, 1, 16);
});

const originalFetch = global.fetch;

// Signed in, as Home always is: a start's try is kept for the person (start-try.ts).
beforeEach(() => {
  appQueryClient.setQueryData(authKeys.currentUser(), { id: "sam" });
});

afterEach(() => {
  global.fetch = originalFetch;
  cleanup();
  takeFailedStart();
});

afterAll(() => GlobalRegistrator.unregister());

const WORDS = "Plan my week";

function defaultBot(): AgentProfile {
  return {
    id: "default",
    name: "Default",
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    avatarSeed: "seed",
    builtIn: false,
    canManage: true,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    mine: true,
    roleDescription: "Role",
    systemOwned: false,
    title: "Title",
    visibility: "private",
    packageBotId: "general-assistant",
  };
}

function renderHome() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(agentKeys.list(false), [defaultBot()]);
  // Home, the placeholder it opens on send, and the conversation a start opens.
  const rootRoute = createRootRoute({ component: Outlet });
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      validateSearch: HomeRoute.options.validateSearch,
      component: HomeRoute.options.component,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/start/$startId",
      component: () => <p>Starting</p>,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      component: () => <p>Opened</p>,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return Object.assign(
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
    { router },
  );
}

type Answer = "refused" | "lost" | "made";

/**
 * The server's createConversation: each request answered in turn, and, as the server does, a request
 * whose `Idempotency-Key` it has made a conversation under gets that conversation again.
 */
function installServer(answers: Answer[]) {
  const keys: string[] = [];
  const made = new Map<string, string>();
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === CONVERSATIONS_PATH && init?.method === "POST") {
        const key = new Headers(init.headers).get("Idempotency-Key") ?? "";
        keys.push(key);
        const conversation = (id: string) =>
          Response.json(
            {
              conversation: {
                id,
                name: "Default",
                botIds: ["default"],
                threadId: `thread-${id}`,
                active: true,
                lastMessageAt: null,
              },
            },
            { status: 201 },
          );
        const before = made.get(key);
        if (before) return conversation(before);
        const answer = answers.shift() ?? "made";
        if (answer === "refused")
          return problem(503, "The service is unavailable.");
        const id = `conversation-${made.size + 1}`;
        made.set(key, id);
        // Made, and its answer lost on the way back.
        if (answer === "lost") throw new TypeError("Failed to fetch");
        return conversation(id);
      }
      // The page's own reads answer, as a server's do.
      return Response.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  return { keys, made };
}

async function sendFromHome(view: ReturnType<typeof renderHome>) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(await view.findByRole("textbox", { name: "Message" }), WORDS);
  await user.click(await view.findByRole("button", { name: "Send message" }));
  return user;
}

const notice = (view: ReturnType<typeof renderHome>) =>
  view.findByRole("group", { name: "How the turn ended" });

test("a start that failed comes back to Home as the app's notice, with the words in the box and Try again", async () => {
  const server = installServer(["refused"]);
  const view = renderHome();

  const user = await sendFromHome(view);

  const ended = await notice(view);
  within(ended).getByRole("alert");
  expect(view.container.textContent ?? "").not.toMatch(/HTTP \d{3}/);
  await waitFor(() =>
    expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
      WORDS,
    ),
  );

  await user.click(within(ended).getByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/channel/conversation-1"),
  );
  expect(server.made.size).toBe(1);
});

test("Try again after a start whose answer was lost gets the conversation the first try made, never a second", async () => {
  const server = installServer(["lost"]);
  const view = renderHome();

  const user = await sendFromHome(view);

  const ended = await notice(view);
  await user.click(within(ended).getByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/channel/conversation-1"),
  );
  // Both tries under one key: the server made one conversation.
  expect(server.keys).toHaveLength(2);
  expect(new Set(server.keys).size).toBe(1);
  expect(server.made.size).toBe(1);
});
