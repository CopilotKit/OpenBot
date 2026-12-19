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
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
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
import { followHistory, useOpensFromHere } from "@/lib/history-trail";
import { pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/** A Bot's page has no Back, however it is opened; the Bot's own pages lead back up to it. */

const originalFetch = globalThis.fetch;
const clients: QueryClient[] = [];
const stops: (() => void)[] = [];

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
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

function drawAt(path: string, { follow = false } = {}) {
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
      page("/channel/$channelId", function Conversation() {
        // As a conversation's pane does: a press in it marks the page it opens as opened from it.
        const opens = useOpensFromHere();
        return (
          <div onClickCapture={opens}>
            <Link params={{ agentId: EXPENSES.id }} to="/bots/$agentId">
              Open Expenses
            </Link>
            <Link params={{ botId: EXPENSES.id }} to="/bot-admin/$botId">
              Open Expenses in Bot admin
            </Link>
          </div>
        );
      }),
      page("/bots", () => <h1>Bots</h1>),
      page("/bot-admin", () => <h1>Bot admin</h1>),
      page("/bot-admin/$botId", function BotAdmin() {
        const { botId } = useParams({ strict: false }) as { botId: string };
        return (
          <BotAdminBotPage botId={botId} tab="overview">
            {() => null}
          </BotAdminBotPage>
        );
      }),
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
            // As the app's Activity: it belongs to the Bot's Overview tab.
            tab="overview"
            title="Activity"
          >
            {() => null}
          </BotSubpage>
        );
      }),
    ]),
  });
  // As the app's router does: the steps are written down, so a page knows what opened it.
  if (follow) stops.push(followHistory(router as never));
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

// Regression, 17 Dec 2026: a Bot's page in Bot admin, opened from a conversation, showed
// "‹ Conversation" above it as well as its X. The prototype draws the X alone: one way out.
test("a Bot's page in Bot admin opened from a conversation has its close and no Back", async () => {
  const { view, user, router } = drawAt("/channel/c-1", { follow: true });
  await user.click(
    await view.findByRole("link", { name: "Open Expenses in Bot admin" }),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/bot-admin/expenses"),
  );
  expect(await aboveTitle(view, "Expenses")).toEqual([]);
  const main = view.container.querySelector("main") as HTMLElement;
  await user.click(
    within(main).getByRole("button", {
      name: "Close this Bot and go back to Bot admin",
    }),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/bot-admin"),
  );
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
