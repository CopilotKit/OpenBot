import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { useDockTakeOver } from "@/components/main-chat/use-dock-take-over";
import { type AgentChannel, channelQueryOptions } from "@/lib/channels/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import {
  CONVERSATIONS_PATH,
  conversationPath,
  ORGANIZATION_PATH,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * TAKE OVER FROM A BOT'S MAIN CHAT, BESIDE THE WORK THAT ASKED.
 *
 * A Bot's main chat lists everything its work waits on the person for, its subthreads' included. Beside
 * a request raised in a subthread the Bot drives, the dock offers Take over: it takes that subthread
 * over, naming the run as the server last said it, and opens it, where the person now drives. Beside
 * the main chat's own request, and one in a subthread the person already drives, it offers nothing.
 *
 * Everything below `fetch` is real: the dock, the hooks, the generated client, the query cache, the
 * router. The server here keeps the subthread's driver and run, as the API says it does.
 */
const NativeResponse = globalThis.Response;
const MAIN = "main-ledger";
const DRIVEN = "sub-pricing";
const MINE = "sub-renewals";
const LEDGER = "ledger";
const REQUESTS = `${ORGANIZATION_PATH}/people/me/requests`;

let run = 6;
/** Who drives the subthread the Bot drives, as the server has it now. */
let driver = "bot";
/**
 * Whether the main chat's page of subthreads holds the ones the requests were raised in. A main chat
 * has more subthreads than one page, and work is handed out after the page was read: the dock can't
 * lean on it.
 */
let listed = true;
let asked: { path: string; body: unknown }[] = [];
/** While set, the server holds its answer to a take over until it is let go (`answer`). */
let held: Promise<void> | null = null;
let answer = () => {};
/** The requests whose work the dock's Stop was pressed for. */
let stopped: string[] = [];
let originalFetch: typeof fetch;

const subthread = (id: string, name: string, driver: string, at: number) => ({
  id,
  name,
  botIds: [LEDGER],
  threadId: `thread-${id}`,
  active: true,
  lastMessageAt: null,
  originConversationId: MAIN,
  driver,
  tookOver: driver === "person",
  run: at,
});

const request = (id: string, conversationId: string, subject: string) => {
  const at = new Date(Date.UTC(2026, 11, 31, 10, id.length)).toISOString();
  return {
    id,
    version: 1,
    kind: "question",
    state: "open",
    botId: LEDGER,
    askingBotId: LEDGER,
    conversationId,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject,
    message: null,
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "question", id },
    job: {
      taskId: null as string | null,
      runId: null,
      title: subject,
      state: "running",
      canStop: false,
    },
    later: null,
    receipt: null,
  };
};

const EVERY_REQUEST = [
  request("q-main", MAIN, "Which week counts as last week?"),
  request("q-driven", DRIVEN, "Include the enterprise tier?"),
];
/** What the server lists as waiting on the person. */
let waiting: ReturnType<typeof request>[] = EVERY_REQUEST;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (url.pathname === REQUESTS)
        return NativeResponse.json({
          requests: waiting,
          counts: { open: waiting.length, later: 0 },
          nextCursor: null,
        });
      if (
        url.pathname === CONVERSATIONS_PATH &&
        url.searchParams.get("subthreadsOf") === MAIN
      )
        return NativeResponse.json({
          conversations: listed
            ? [
                subthread(DRIVEN, "Pricing page draft", "bot", run),
                subthread(MINE, "Renewals", "person", 2),
              ]
            : [],
          nextCursor: null,
        });
      if (url.pathname === conversationPath(DRIVEN) && method === "GET")
        return NativeResponse.json({
          conversation: subthread(DRIVEN, "Pricing page draft", driver, run),
        });
      if (url.pathname === conversationPath(MINE) && method === "GET")
        return NativeResponse.json({
          conversation: subthread(MINE, "Renewals", "person", 2),
        });
      if (url.pathname === conversationPath(MAIN) && method === "GET")
        return NativeResponse.json({
          conversation: {
            ...subthread(MAIN, "Ledger", "person", 0),
            main: true,
            originConversationId: null,
          },
        });
      if (url.pathname === conversationPath(DRIVEN, "/take-over")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          expectedRun: number;
        };
        asked.push({ path: url.pathname, body });
        if (held) await held;
        // The caller drives it already: answered as it stands, whatever run it names (the API's own rule).
        if (driver === "person")
          return NativeResponse.json({
            conversationId: DRIVEN,
            driver: "person",
            tookOver: true,
            run,
          });
        if (body.expectedRun !== run)
          return problem(
            409,
            "Someone else changed who drives this subthread.",
            "DRIVER_CHANGED",
          );
        run += 1;
        driver = "person";
        return NativeResponse.json({
          conversationId: DRIVEN,
          driver: "person",
          tookOver: true,
          run,
        });
      }
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  asked = [];
  held = null;
  stopped = [];
  driver = "bot";
  listed = true;
  waiting = EVERY_REQUEST;
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

const MAIN_CHAT = {
  id: MAIN,
  name: "Ledger",
  agentIds: [LEDGER],
  threadId: "thread-main",
  active: true,
  lastMessageAt: null,
  main: true,
} as AgentChannel;

/** The main chat's dock, as the conversation screen draws it. */
function MainChatDock() {
  const takeOver = useDockTakeOver(MAIN_CHAT);
  const dock = useRequestDock({
    ...takeOver,
    conversationId: MAIN,
    botId: LEDGER,
    botName: "Ledger",
    // Ledger has no finish of its own here: drawn in its seed's.
    savedFinishOf: () => null,
    active: true,
    onReplyMessage: async () => undefined,
    onStop: (request) => {
      stopped.push(request.id);
    },
  });
  return <div>{dock.dock}</div>;
}

function Opened() {
  const { channelId } = useParams({ strict: false });
  return <p>Opened {channelId}</p>;
}

function draw() {
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), true);
  queryClient.setQueryData(requestKeys.served(organization), true);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: true,
  } satisfies DeploymentCapabilities);
  const root = createRootRoute({ component: Outlet });
  const routeTree = root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: "/",
      component: MainChatDock,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/channel/$channelId",
      component: Opened,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

test("from a main chat, Take over beside a subthread's request takes that subthread over and opens it", async () => {
  run = 6;
  const view = draw();
  const user = userEvent.setup({ document });
  // The main chat's own question leads, with nothing to take over; next, the Bot's work.
  await view.findByRole("heading", { name: "Which week counts as last week?" });
  expect(view.queryByRole("button", { name: "Take over" })).toBeNull();
  await user.click(view.getByRole("button", { name: "Next request" }));
  await view.findByRole("heading", { name: "Include the enterprise tier?" });
  const takeOver = await view.findByRole("button", { name: "Take over" });

  await user.click(takeOver);
  await view.findByText(`Opened ${DRIVEN}`);
  // Named against the subthread's run as the server said it.
  expect(asked).toEqual([
    { path: conversationPath(DRIVEN, "/take-over"), body: { expectedRun: 6 } },
  ]);
});

/*
 * ONE PRESS (staging, 2 Jan 2027): a second press of the dock's Take over went to the server too,
 * named the run read before the first, and came back "The subthread changed hands". Take over is busy
 * from its press until the server answers: the rest of a double click, and a press made because
 * nothing seemed to happen, send nothing. The Stop beside it waits with it, so the press that was
 * aimed at Take over never ends the job the person is taking over.
 */
test("a double press of Take over sends one take over, and Stop beside it waits until the take over lands", async () => {
  run = 6;
  waiting = [
    {
      ...request("q-driven", DRIVEN, "Include the enterprise tier?"),
      job: {
        taskId: "task-pricing",
        runId: null,
        title: "Include the enterprise tier?",
        state: "running",
        canStop: true,
      },
    },
  ];
  held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const view = draw();
  const user = userEvent.setup({ document });
  await view.findByRole("heading", { name: "Include the enterprise tier?" });
  const takeOver = await view.findByRole("button", { name: "Take over" });

  await user.dblClick(takeOver);
  await waitFor(() => expect(asked.length).toBe(1));
  // Busy while the server holds its answer, and a press on it or on Stop beside it does nothing.
  expect(takeOver.getAttribute("aria-busy")).toBe("true");
  await user.click(takeOver);
  await user.click(view.getByRole("button", { name: "Stop" }));
  await settleReactWork();

  answer();
  await view.findByText(`Opened ${DRIVEN}`);
  await settleReactWork();
  expect({ asked, stopped }).toEqual({
    asked: [
      {
        path: conversationPath(DRIVEN, "/take-over"),
        body: { expectedRun: 6 },
      },
    ],
    stopped: [],
  });
});

/*
 * In real use the dock lost Take over in the main chat's dock: it was decided from the first page
 * of the main chat's subthreads, which leaves out older work and work handed out since the page was
 * read. Who drives is read from the subthread the request was raised in, by its id, as the driver
 * bar and the work item's menu read it.
 */
test("Take over shows beside work the main chat's page of subthreads doesn't hold", async () => {
  run = 6;
  listed = false;
  waiting = [request("q-driven", DRIVEN, "Include the enterprise tier?")];
  const view = draw();
  const user = userEvent.setup({ document });
  await view.findByRole("heading", { name: "Include the enterprise tier?" });
  await user.click(await view.findByRole("button", { name: "Take over" }));
  await view.findByText(`Opened ${DRIVEN}`);
  expect(asked).toEqual([
    { path: conversationPath(DRIVEN, "/take-over"), body: { expectedRun: 6 } },
  ]);
});

/*
 * The design's main dock leads with the work its Bot drives. Staging's main chat showed first a newer
 * question from a subthread the person drives, with nothing to take over, and the Bot's work, with
 * Take over, behind it. The person's own questions stay in the dock, after.
 */
test("with both kinds waiting, the first card is the Bot's work, with Take over; the person's own follows", async () => {
  run = 6;
  waiting = [
    // Newer, from a subthread the person drives.
    request("q-mine-newest", MINE, "Which renewal first?"),
    request("q-driven", DRIVEN, "Include the enterprise tier?"),
  ];
  const view = draw();
  const user = userEvent.setup({ document });
  await view.findByRole("heading", { name: "Include the enterprise tier?" });
  await view.findByRole("button", { name: "Take over" });
  expect(
    view.queryByRole("heading", { name: "Which renewal first?" }),
  ).toBeNull();
  await user.click(view.getByRole("button", { name: "Next request" }));
  await view.findByRole("heading", { name: "Which renewal first?" });
  expect(view.queryByRole("button", { name: "Take over" })).toBeNull();
});

test("beside the main chat's own request, and work the person already drives, there is nothing to take over", async () => {
  for (const [id, conversation, subject] of [
    ["q-main", MAIN, "Which week counts as last week?"],
    ["q-mine", MINE, "Which renewal first?"],
  ] as const) {
    waiting = [request(id, conversation, subject)];
    const view = draw();
    await view.findByRole("heading", { name: subject });
    // Once the conversation it was raised in is read, the dock has decided.
    await waitFor(() =>
      expect(
        queryClient.getQueryState(channelQueryOptions(conversation).queryKey)
          ?.status,
      ).toBe("success"),
    );
    await settleReactWork();
    await view.findByRole("button", { name: "Later" });
    expect(view.queryByRole("button", { name: "Take over" })).toBeNull();
    cleanup();
    queryClient.clear();
  }
  expect(asked).toEqual([]);
});
