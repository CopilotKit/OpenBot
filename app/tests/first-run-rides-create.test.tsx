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
import { cleanup, render, waitFor } from "@testing-library/react";
import { authKeys } from "@/lib/auth/queries";
import { useStartChannel } from "@/lib/channels/start";
import type { FirstRunSource } from "@/lib/copilot/first-run-source";
import { deploymentKeys } from "@/lib/deployment/queries";
import { sendNewSubthread } from "@/lib/main-chat/new-subthread";
import { mainChatKeys } from "@/lib/main-chat/queries";
import { queryClient as appQueryClient } from "@/query-client";
import { mockModuleForThisFile } from "./module-mock";

// A page's start, mounted once per test: past bun's 5 s on a loaded machine.
setDefaultTimeout(15_000);

/**
 * A FIRST MESSAGE'S RUN LEAVES IN THE REQUEST THAT MAKES ITS CONVERSATION, WITH NOTHING IN FRONT OF
 * IT: A NEW SUBTHREAD, AND NEW CHAT WITH A MODEL PICKED FIRST.
 *
 * A new subthread never carried its run, and a model picked before the first message turned the run
 * in the create off. Either way the app made the conversation, saved the pick (a PUT), opened the
 * screen, waited for it to be ready, and only then posted the run: each step a round trip in a row,
 * each queued behind the new screen's own reads, so a slow server turned into seconds between Send
 * and the Bot being asked anything. ChatGPT, Grok and the AI SDK's chat template start the answer in
 * the request that creates the chat.
 *
 * THE BUDGET IS "NOTHING ELSE FIRST", NOT A CLOCK. Every request but the create is held unanswered
 * for the whole test, as a server too slow to answer them would hold them. The send must still end
 * with its run in the create: a send that waited on any of them (the pick's PUT, a read, the screen's
 * own run) never gets there.
 *
 * The real send functions, the real query cache and mutations, and the server at the HTTP boundary,
 * answering as the API does (createConversation and createSubthread with `run` answer its start). The
 * page's CopilotKit stands in for the run's build: happy-dom draws no runtime, and what the run
 * carries is first-run-in-create-browser.test.tsx's to check.
 *
 * FAILED BEFORE THIS CHANGE: the subthread went without its run and then waited on the pick's PUT;
 * New chat with a pick went without its run, and then waited on the pick's PUT.
 */

await mockModuleForThisFile("@/lib/copilot/first-run-source", (before) => ({
  ...before,
  useFirstRunSource: () => SOURCE,
}));
await mockModuleForThisFile("@/lib/copilot/first-run", (before) => ({
  ...before,
  buildFirstRun: async (input: { message: { id: string } }) => ({
    threadId: "",
    runId: `run-${input.message.id}`,
    messages: [input.message],
  }),
}));
await mockModuleForThisFile("@/lib/copilot/run-parts", (before) => ({
  ...before,
  firstRunBody: async (run: unknown) => ({ body: run, carried: [] }),
}));

/** The page's CopilotKit, joined through the thread's gateway (Intelligence mode). */
const SOURCE = (): FirstRunSource =>
  ({
    copilotkit: { runtimeMode: "intelligence" },
    ui: undefined,
  }) as never;

const PICK = { model: "gpt-test", effort: "high" };
const BOT = "bot-sage";
const MAIN = "main-1";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

// Signed in: a start's try and a first message are kept for the person.
beforeEach(() =>
  appQueryClient.setQueryData(authKeys.currentUser(), {
    id: "person-ann",
    name: "Ann",
    email: "ann@northwind.example",
  } as never),
);

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  cleanup();
});

const CREATE_CONVERSATION = /\/api\/v2\/organizations\/[^/]+\/conversations$/;
const CREATE_SUBTHREAD =
  /\/api\/v2\/organizations\/[^/]+\/conversations\/([^/]+)\/subthreads$/;

type Sent = { method: string; path: string; body: Record<string, unknown> };

/**
 * The server: the creates answered as the API answers them, with the run's start where one came with
 * it, and every other request held unanswered, as a server too slow to answer it would hold it.
 */
function installServer() {
  const sent: Sent[] = [];
  const held: string[] = [];
  const conversation = (id: string, origin?: string) => ({
    id,
    name: "Sage",
    botIds: [BOT],
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: null,
    ...(origin ? { originConversationId: origin, driver: "person" } : {}),
  });
  const started = (id: string, body: Record<string, unknown>) =>
    body.run
      ? {
          run: {
            status: 200,
            body: {
              threadId: `thread-${id}`,
              runId: (body.run as { runId?: string }).runId,
              joinToken: "join",
            },
          },
        }
      : {};
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const path = new URL(url, "http://openbot.test").pathname;
      const method = (init?.method ?? "GET").toUpperCase();
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {};
      sent.push({ method, path, body });
      if (method === "POST" && CREATE_CONVERSATION.test(path))
        return Response.json(
          { conversation: conversation("made-1"), ...started("made-1", body) },
          { status: 201 },
        );
      const subthread = CREATE_SUBTHREAD.exec(path);
      if (method === "POST" && subthread)
        return Response.json(
          {
            conversation: conversation("sub-1", subthread[1]),
            ...started("sub-1", body),
          },
          { status: 201 },
        );
      held.push(`${method} ${path}`);
      return new Promise<Response>(() => undefined);
    },
    { preconnect: originalFetch.preconnect },
  );
  return { sent, held };
}

function queries(capabilities: Record<string, boolean>) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  client.setQueryData(deploymentKeys.capabilities(), capabilities as never);
  client.setQueryData(mainChatKeys.main(BOT), MAIN);
  return client;
}

const WITH_PICKS = { firstRunInCreate: true, firstRunWithPicks: true };

test("a new subthread with a model picked first: its run and its pick leave in the create, and nothing waits in front", async () => {
  const server = installServer();
  const client = queries(WITH_PICKS);
  const subthread = await sendNewSubthread(client, {
    botId: BOT,
    text: "Look into the contract.",
    startKey: crypto.randomUUID(),
    pick: PICK,
    skipApprovals: null,
    firstRun: { messageId: "message-1", source: SOURCE },
  });
  expect(subthread.id).toBe("sub-1");
  const writes = server.sent.filter((one) => one.method !== "GET");
  expect(writes).toHaveLength(1);
  expect(CREATE_SUBTHREAD.exec(writes[0]?.path ?? "")?.[1]).toBe(MAIN);
  expect(writes[0]?.body.model).toEqual(PICK);
  expect(writes[0]?.body.run).toMatchObject({ runId: "run-message-1" });
});

test("a new subthread on the default model: its run leaves in the create, and nothing waits in front", async () => {
  const server = installServer();
  const client = queries(WITH_PICKS);
  await sendNewSubthread(client, {
    botId: BOT,
    text: "Look into the contract.",
    startKey: crypto.randomUUID(),
    pick: null,
    skipApprovals: null,
    firstRun: { messageId: "message-2", source: SOURCE },
  });
  const writes = server.sent.filter((one) => one.method !== "GET");
  expect(writes).toHaveLength(1);
  expect(writes[0]?.body.model).toBeUndefined();
  expect(writes[0]?.body.run).toMatchObject({ runId: "run-message-2" });
});

test("a server from before this: the subthread is made alone, and the pick is saved before its screen sends the run, as before", async () => {
  const server = installServer();
  const client = queries({ firstRunInCreate: true });
  // The pick's save is held by this server, so the send waits on it, as it always did.
  void sendNewSubthread(client, {
    botId: BOT,
    text: "Look into the contract.",
    startKey: crypto.randomUUID(),
    pick: PICK,
    skipApprovals: null,
    firstRun: { messageId: "message-3", source: SOURCE },
  });
  await waitFor(() =>
    expect(server.held.some((one) => one.includes("/model-choices/"))).toBe(
      true,
    ),
  );
  const create = server.sent.find((one) => CREATE_SUBTHREAD.test(one.path));
  expect(create?.body.run).toBeUndefined();
  expect(create?.body.model).toBeUndefined();
});

/** New chat's start, on a page with a router, as Home and New chat hold it. */
function startPage(client: QueryClient) {
  let start: ReturnType<typeof useStartChannel>["start"] | undefined;
  const rootRoute = createRootRoute({
    component: () => {
      start = useStartChannel("new-chat").start;
      return <Outlet />;
    },
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        component: () => <p>New chat</p>,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/channel/$channelId",
        component: () => <p>Opened</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, router, start: () => start };
}

test("New chat with a model picked first: its run and its pick leave in the create, and nothing waits in front", async () => {
  const server = installServer();
  const client = queries(WITH_PICKS);
  const page = startPage(client);
  await waitFor(() => expect(page.start()).toBeDefined());
  await page.start()?.(BOT, "Plan my week.", PICK);
  await waitFor(() =>
    expect(page.router.state.location.pathname).toBe("/channel/made-1"),
  );
  const writes = server.sent.filter((one) => one.method !== "GET");
  expect(writes).toHaveLength(1);
  expect(writes[0]?.path).toMatch(CREATE_CONVERSATION);
  expect(writes[0]?.body.model).toEqual(PICK);
  expect(writes[0]?.body.run).toBeDefined();
});
