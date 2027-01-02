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
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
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
import {
  conversationPath,
  ORGANIZATION_PATH,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A HELPER'S QUESTION IS ANSWERED IN THE MAIN CHAT, NEVER IN THE SUBTHREAD (R72).
 *
 * A job runs in a subthread of its Bot's main chat. The job's Bot hands part of it to another Bot,
 * which asks the person; the server files that question in the job's subthread, raised by the helper
 * through the job's Bot (`askingBotId` is the helper, `botId` the job's Bot). The design keeps it out of
 * Subthreads: it is answered in the main chat's dock, with everything else the Bot's work waits on,
 * and the Inbox. The job's own Bot asking in the subthread it drives is still answered in that
 * subthread's dock.
 *
 * FAILED BEFORE: every conversation's dock listed every request raised in it, so the subthread's dock
 * showed the helper's question too.
 *
 * Everything below `fetch` is real: both docks as the conversation screen builds them (`useDockTakeOver`
 * then `useRequestDock`), the generated client, the query cache. The server lists requests by Bot and
 * conversation, as the API says it does.
 */
const NativeResponse = globalThis.Response;
const MAIN = "main-ledger";
const JOB = "sub-weekly-report";
const LEDGER = "ledger";
const RESEARCH = "research";
const REQUESTS = `${ORGANIZATION_PATH}/people/me/requests`;
const HELPERS = "Which region is the report for?";
const OWN = "Send it to the whole team?";

let originalFetch: typeof fetch;

const request = (
  id: string,
  askingBotId: string,
  subject: string,
  minute: number,
) => {
  const at = new Date(Date.UTC(2027, 0, 1, 10, minute)).toISOString();
  return {
    id,
    version: 1,
    kind: "question",
    state: "open",
    botId: LEDGER,
    askingBotId,
    conversationId: JOB,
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
      title: "Weekly report",
      state: "running",
      canStop: false,
    },
    later: null,
    receipt: null,
  };
};

const WAITING = [
  // Newest: the helper's, raised through the job's Bot.
  request("q-helper", RESEARCH, HELPERS, 2),
  request("q-own", LEDGER, OWN, 1),
];

const JOB_SUBTHREAD = {
  id: JOB,
  name: "Weekly report",
  botIds: [LEDGER],
  threadId: `thread-${JOB}`,
  active: true,
  lastMessageAt: null,
  originConversationId: MAIN,
  driver: "bot",
  tookOver: false,
  run: 3,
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
      if (url.pathname === REQUESTS) {
        // As the server lists them: by Bot, and by the conversation they were raised in when asked.
        const bot = url.searchParams.get("botId");
        const conversation = url.searchParams.get("conversationId");
        const requests = WAITING.filter(
          (one) =>
            (!bot || one.botId === bot) &&
            (!conversation || one.conversationId === conversation),
        );
        return NativeResponse.json({
          requests,
          counts: { open: requests.length, later: 0 },
          nextCursor: null,
        });
      }
      if (url.pathname === conversationPath(JOB) && method === "GET")
        return NativeResponse.json({ conversation: JOB_SUBTHREAD });
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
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

const SUBTHREAD = {
  id: JOB,
  name: "Weekly report",
  agentIds: [LEDGER],
  threadId: `thread-${JOB}`,
  active: true,
  lastMessageAt: null,
  originConversationId: MAIN,
} as AgentChannel;

/** One conversation's dock, as the conversation screen builds it. */
function Dock({ channel }: { channel: AgentChannel }) {
  const takeOver = useDockTakeOver(channel);
  const dock = useRequestDock({
    ...takeOver,
    conversationId: channel.id,
    botId: LEDGER,
    botName: "Ledger",
    savedFinishOf: () => null,
    active: true,
    onReplyMessage: async () => undefined,
  });
  return (
    <section aria-label={channel.main ? "Main chat" : "Subthread"}>
      {dock.dock}
    </section>
  );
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
      component: () => (
        <>
          <Dock channel={MAIN_CHAT} />
          <Dock channel={SUBTHREAD} />
        </>
      ),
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

test("a helper's question is in the main chat's dock and not the subthread's; the job's own Bot's question stays in the subthread's", async () => {
  const view = draw();
  const user = userEvent.setup({ document });
  const main = within(
    await view.findByRole("region", { name: "Main chat" }),
  );
  const subthread = within(
    await view.findByRole("region", { name: "Subthread" }),
  );

  // The subthread's dock: the job's own Bot's question, alone.
  await subthread.findByRole("heading", { name: OWN });
  await settleReactWork();
  expect(subthread.queryByRole("heading", { name: HELPERS })).toBeNull();
  expect(subthread.queryByRole("button", { name: "Next request" })).toBeNull();

  // The main chat's dock: both, the helper's first (newest).
  await main.findByRole("heading", { name: HELPERS });
  await user.click(main.getByRole("button", { name: "Next request" }));
  await main.findByRole("heading", { name: OWN });
});
