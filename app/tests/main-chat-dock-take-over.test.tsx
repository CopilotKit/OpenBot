import {
  CONVERSATIONS_PATH,
  conversationPath,
  ORGANIZATION_PATH,
  problem,
} from "./conversations-api";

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
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { useDockTakeOver } from "@/components/main-chat/use-dock-take-over";
import type { AgentChannel } from "@/lib/channels/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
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
let asked: { path: string; body: unknown }[] = [];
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
      taskId: null,
      runId: null,
      title: subject,
      state: "running",
      canStop: false,
    },
    later: null,
    receipt: null,
  };
};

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
          requests: [
            request("q-main", MAIN, "Which week counts as last week?"),
            request("q-driven", DRIVEN, "Include the enterprise tier?"),
          ],
          counts: { open: 2, later: 0 },
          nextCursor: null,
        });
      if (
        url.pathname === CONVERSATIONS_PATH &&
        url.searchParams.get("subthreadsOf") === MAIN
      )
        return NativeResponse.json({
          conversations: [
            subthread(DRIVEN, "Pricing page draft", "bot", run),
            subthread(MINE, "Renewals", "person", 2),
          ],
          nextCursor: null,
        });
      if (url.pathname === conversationPath(DRIVEN) && method === "GET")
        return NativeResponse.json({
          conversation: subthread(DRIVEN, "Pricing page draft", "bot", run),
        });
      if (url.pathname === conversationPath(DRIVEN, "/take-over")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          expectedRun: number;
        };
        asked.push({ path: url.pathname, body });
        if (body.expectedRun !== run)
          return problem(
            409,
            "Someone else changed who drives this subthread.",
            "DRIVER_CHANGED",
          );
        run += 1;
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
  // The newest request shows first: the one the Bot raised in the subthread it drives.
  await view.findByRole("heading", { name: "Include the enterprise tier?" });
  const takeOver = await view.findByRole("button", { name: "Take over" });

  await user.click(takeOver);
  await view.findByText(`Opened ${DRIVEN}`);
  // Named against the subthread's run as the server said it.
  expect(asked).toEqual([
    { path: conversationPath(DRIVEN, "/take-over"), body: { expectedRun: 6 } },
  ]);
});
