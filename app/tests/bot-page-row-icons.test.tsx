import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import { BotProfileRoutePage } from "@/components/bot-profile/page";
import type { AgentProfile as Bot } from "@/lib/agents/queries";
import {
  activityResponse,
  answerBotAttention,
  answerBotsList,
  botOperationPath,
  botPath,
  botResponse,
  handoffResponse,
  lifecycleOf,
  lifecycleResponse,
} from "./bots-api";
import { pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Every setting on a Bot's page carries its icon on a tile, as the design draws the page: Active,
 * Notifications, Message, Activity, each of its settings, and what can be done to it. The tile is
 * `ItemMedia`'s, so it takes the card row's look where the rows are cards. Before, no row had one.
 */

const originalFetch = globalThis.fetch;
const clients: QueryClient[] = [];

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const EXPENSES = {
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id: "expenses",
  name: "Expenses",
  title: "Check expense claims against the policy",
  roleDescription: "Review receipts.",
  avatarSeed: "expenses",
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
} as Bot;

function serve() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    const list =
      answerBotsList(input, init, { visible: [EXPENSES] }) ??
      answerBotAttention(input, init, { bots: [] });
    if (list) return list;
    if (path === botPath(EXPENSES.id)) return botResponse(EXPENSES);
    if (path === botOperationPath(EXPENSES.id, "lifecycle"))
      return lifecycleResponse(lifecycleOf(EXPENSES.id));
    if (path === botOperationPath(EXPENSES.id, "activity"))
      return activityResponse();
    if (path === botOperationPath(EXPENSES.id, "handoff"))
      return handoffResponse();
    if (path === `${botPath(EXPENSES.id)}/grants`)
      return Response.json({ grants: [], nextCursor: null });
    return Response.json({});
  }) as unknown as typeof fetch;
}

function drawBotPage() {
  serve();
  const root = createRootRoute({
    component: () => (
      <main>
        <Outlet />
      </main>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/bots/expenses"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/bots/$agentId",
        component: function Bot() {
          const { agentId } = useParams({ strict: false }) as {
            agentId: string;
          };
          return <BotProfileRoutePage agentId={agentId} />;
        },
      }),
    ]),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(queryClient);
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** Each row of the section under `title`, by its title, and whether it carries an icon on a tile. */
async function rowsUnder(view: ReturnType<typeof render>, title: string) {
  const heading = await view.findByRole("heading", { level: 2, name: title });
  const section = heading.closest("section") as HTMLElement;
  return [...section.querySelectorAll('[data-slot="item"]')].map((row) => [
    row.querySelector('[data-slot="item-title"]')?.textContent,
    row.querySelector('[data-slot="item-media"][data-variant="icon"] svg') !==
      null,
  ]);
}

test("every setting on a Bot's page carries its icon on a tile", async () => {
  const view = drawBotPage();
  // Settled once the last row of the page, Activity, has its summary.
  await view.findByText("No tasks, routines or goals yet");
  expect(await rowsUnder(view, "For you")).toEqual([
    ["Active", true],
    ["Notifications", true],
    ["Message Expenses", true],
    ["Activity", true],
  ]);
  const settings = await rowsUnder(view, "Settings for this Bot");
  expect(settings.length).toBeGreaterThan(0);
  expect(settings.filter(([, icon]) => !icon)).toEqual([]);
  expect(await rowsUnder(view, "Manage")).toEqual([
    ["Pinned", true],
    ["Hidden", true],
    ["Duplicate", true],
    ["Reset", true],
    ["Delete", true],
  ]);
});
