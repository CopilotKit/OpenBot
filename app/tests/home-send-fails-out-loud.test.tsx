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
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient as appQueryClient } from "@/query-client";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { problem } from "./conversations-api";
import { drawHomeWithoutSidebarToggle } from "./home-fallback-routing.fixture";
import { mockModuleForThisFile } from "./module-mock";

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
 * createConversation returns the first result again for a request with the same `Idempotency-Key` and
 * body, and refuses the same key with another body (409 IDEMPOTENCY_KEY_CONFLICT).
 */
await drawHomeWithoutSidebarToggle();

/*
 * The page's CopilotKit, which builds the first run that goes with the request where the deployment
 * takes it (`firstRunInCreate`), stands in here: happy-dom draws no runtime.
 */
await mockModuleForThisFile("@/lib/copilot/first-run-source", (before) => ({
  ...before,
  useFirstRunSource: () => () => ({
    copilotkit: { runtimeMode: "intelligence" },
    ui: {},
  }),
}));
await mockModuleForThisFile("@/lib/copilot/first-run", (before) => ({
  ...before,
  buildFirstRun: async (input: { message: { id: string } }) => ({
    threadId: "",
    runId: `run-${input.message.id}`,
    messages: [input.message],
  }),
  holdFirstRunAnswer: () => undefined,
}));
await mockModuleForThisFile("@/lib/copilot/run-parts", (before) => ({
  ...before,
  firstRunBody: async (run: unknown) => ({ body: run, carried: [] }),
}));

// Signed in, as Home always is: a start's try is kept for the person (start-try.ts).
beforeEach(() =>
  appQueryClient.setQueryData(authKeys.currentUser(), {
    id: "person-ann",
    name: "Ann",
    email: "ann@northwind.example",
  } as never),
);

beforeAll(() => {
  GlobalRegistrator.register();
  // prompt-area positions its skill menu at a caret with a non-empty box.
  Range.prototype.getBoundingClientRect = () => new DOMRect(8, 8, 1, 16);
});

const originalFetch = global.fetch;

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

/** The deployment's capabilities, once read: it takes a conversation's first run in the request. */
function capabilitiesRead(queryClient: QueryClient) {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    firstRunInCreate: true,
  } as never);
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
    { router, queryClient },
  );
}

type Answer = "refused" | "lost" | "made" | "conflict";

/** createConversation, in whichever organization the person works in. */
const CREATE_CONVERSATION = /^\/api\/v2\/organizations\/[^/]+\/conversations$/;

/**
 * The server's createConversation: each request answered in turn, and, as the server does, a request
 * whose `Idempotency-Key` it has made a conversation under gets that conversation again when it carries
 * the same body, and is refused with 409 IDEMPOTENCY_KEY_CONFLICT when it carries another.
 */
function installServer(answers: Answer[]) {
  const keys: string[] = [];
  const requests: { key: string; body: string }[] = [];
  const made = new Map<string, string>();
  const bodies = new Map<string, string>();
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (CREATE_CONVERSATION.test(url) && init?.method === "POST") {
        const key = new Headers(init.headers).get("Idempotency-Key") ?? "";
        const body = typeof init.body === "string" ? init.body : "";
        keys.push(key);
        requests.push({ key, body });
        const first = bodies.get(key);
        if (first !== undefined && first !== body)
          return problem(
            409,
            "The Idempotency-Key was used for a different request.",
            "IDEMPOTENCY_KEY_CONFLICT",
          );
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
        // A request under this key with another body got here first, from wherever it came: the
        // server holds the key with that body from now on.
        if (answer === "conflict") {
          bodies.set(key, "another request's body");
          return problem(
            409,
            "The Idempotency-Key was used for a different request.",
            "IDEMPOTENCY_KEY_CONFLICT",
          );
        }
        const id = `conversation-${made.size + 1}`;
        made.set(key, id);
        bodies.set(key, body);
        // Made, and its answer lost on the way back.
        if (answer === "lost") throw new TypeError("Failed to fetch");
        return conversation(id);
      }
      // The page's own reads answer, as a server's do.
      return Response.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  return { keys, requests, made };
}

async function sendFromHome(view: ReturnType<typeof renderHome>) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  // A box that kept the person's words from before holds them already.
  if ((box.textContent ?? "") !== WORDS) await user.type(box, WORDS);
  await user.click(await view.findByRole("button", { name: "Send message" }));
  return user;
}

/*
 * A start goes through its placeholder and the Bot's model pick before its request leaves, which here,
 * with every other read of the page answered "not found", takes seconds: waited for as long.
 */
const SETTLED = { timeout: 10_000 };

const notice = (view: ReturnType<typeof renderHome>) =>
  view.findByRole("group", { name: "How the turn ended" }, SETTLED);

/** The page opened on `path`: the conversation the start made. */
const opens = (view: ReturnType<typeof renderHome>, path: string) =>
  waitFor(
    () => expect(view.router.state.location.pathname).toBe(path),
    SETTLED,
  );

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
  await opens(view, "/channel/conversation-1");
  expect(server.made.size).toBe(1);
});

test("Try again after a start whose answer was lost gets the conversation the first try made, never a second", async () => {
  const server = installServer(["lost"]);
  const view = renderHome();

  const user = await sendFromHome(view);

  const ended = await notice(view);
  await user.click(within(ended).getByRole("button", { name: "Try again" }));
  await opens(view, "/channel/conversation-1");
  // Both tries under one key: the server made one conversation.
  expect(server.keys).toHaveLength(2);
  expect(new Set(server.keys).size).toBe(1);
  expect(server.made.size).toBe(1);
});

/*
 * THE SAME KEY NEVER GOES WITH ANOTHER BODY. Whether the first run goes with the request follows the
 * deployment's capabilities (and the model picked, and skip approvals). Decided again on Try again, a
 * change in any of them sent the same key with a different body: the server refused it (409
 * IDEMPOTENCY_KEY_CONFLICT), the app took that as a refusal and let the try go, and the next press made
 * a second conversation.
 */
test("Try again sends what the first try sent under its key, whatever changed since, and gets the one conversation", async () => {
  const server = installServer(["lost"]);
  // The deployment's capabilities not read yet: the first try goes without its run.
  const view = renderHome();
  const user = await sendFromHome(view);
  const ended = await notice(view);

  // Read now, so a try decided again would carry the run.
  capabilitiesRead(view.queryClient);
  await user.click(within(ended).getByRole("button", { name: "Try again" }));
  await opens(view, "/channel/conversation-1");

  const bodiesUnder = new Map<string, Set<string>>();
  for (const { key, body } of server.requests)
    bodiesUnder.set(key, (bodiesUnder.get(key) ?? new Set()).add(body));
  expect([...bodiesUnder.values()].map((bodies) => bodies.size)).toEqual([1]);
  expect(server.made.size).toBe(1);
});

test("a key the server says went with another body is never taken as a refusal: the try is kept, and no second conversation is made", async () => {
  const server = installServer(["conflict"]);
  const view = renderHome();
  await sendFromHome(view);
  await notice(view);

  // The words are back in the box, and Send is pressed again.
  await sendFromHome(view);
  await waitFor(() => expect(server.keys).toHaveLength(2), SETTLED);
  // Under the key the first may have landed with: never a new one that makes another conversation.
  expect(new Set(server.keys).size).toBe(1);
  expect(server.made.size).toBe(0);
});
