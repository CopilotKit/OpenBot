import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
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

/*
 * A Bot's page has no Back.
 *
 * Reported by Atai: "when clicking on bot, the bot settings page opens. it has a navigate back to all
 * bots which makes no sense since we did not come from all bots page." It said "‹ Bots" whichever way
 * it was opened, and it is mostly opened from the sidebar's gear or from a conversation. Like the
 * other pages the sidebar opens, it now has none. The Bot's own pages (Activity, Memory, Setup and
 * the rest) still lead back up to it by name.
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
  title: "",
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

/** The server: one Bot and what its page reads about it, and an empty answer for the rest. */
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

function drawAt(path: string) {
  serve();
  const root = createRootRoute({
    component: () => (
      <main>
        <Outlet />
      </main>
    ),
  });
  const page = (at: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: () => root, path: at, component });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: root.addChildren([
      // Where a Bot's page is mostly opened from: a conversation, by its Bot.
      page("/channel/$channelId", () => (
        <Link params={{ agentId: EXPENSES.id }} to="/bots/$agentId">
          Open Expenses
        </Link>
      )),
      page("/bots", () => <h1>Bots</h1>),
      page("/bots/$agentId", function Bot() {
        const { agentId } = useParams({ strict: false }) as {
          agentId: string;
        };
        return <BotProfileRoutePage agentId={agentId} />;
      }),
      page("/bots/$agentId/activity", function Activity() {
        const { agentId } = useParams({ strict: false }) as {
          agentId: string;
        };
        return (
          <BotSubpage
            agentId={agentId}
            description="What it is doing."
            title="Activity"
          >
            {() => null}
          </BotSubpage>
        );
      }),
    ]),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(queryClient);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router, user: userEvent.setup({ document }) };
}

/** Whatever a person can press above the page's title: where a Back would be. */
async function aboveTitle(view: ReturnType<typeof render>, title: string) {
  const heading = await view.findByRole("heading", { level: 1, name: title });
  const main = view.container.querySelector("main") as HTMLElement;
  return [
    ...within(main).queryAllByRole("link"),
    ...within(main).queryAllByRole("button"),
  ]
    .filter(
      (control) =>
        control.compareDocumentPosition(heading) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    )
    .map((control) => control.textContent?.trim());
}

test("a Bot's page opened from a conversation has no Back to Bots, nor any other", async () => {
  const { view, user, router } = drawAt("/channel/c-1");
  await user.click(await view.findByRole("link", { name: "Open Expenses" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/bots/expenses"),
  );
  expect(await aboveTitle(view, "Expenses")).toEqual([]);
});

test("a Bot's page opened from a pasted link or a new tab has no Back", async () => {
  const { view } = drawAt("/bots/expenses");
  expect(await aboveTitle(view, "Expenses")).toEqual([]);
});

test("the Bot's own pages still go back up to it by name", async () => {
  const { view, user, router } = drawAt("/bots/expenses/activity");
  expect(await aboveTitle(view, "Activity")).toEqual(["Expenses"]);
  const main = view.container.querySelector("main") as HTMLElement;
  // A Button drawn as a link, as every page's Back is.
  await user.click(within(main).getByRole("button", { name: "Expenses" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/bots/expenses"),
  );
  expect(await aboveTitle(view, "Expenses")).toEqual([]);
});
