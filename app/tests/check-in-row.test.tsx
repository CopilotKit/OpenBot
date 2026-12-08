import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as React from "react";
import { CheckInRoutePage } from "@/components/suggestions/check-in-page";
import { ProactiveResearchSettings } from "@/components/suggestions/proactive-panel";
import { queryClient } from "@/query-client";
import { PREFERENCES_PATH, preferencesResponse } from "./accounts-api";
import { answerBotsList } from "./bots-api";
import { CONVERSATIONS_PATH, conversationPage } from "./conversations-api";
import { CHECK_INS_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * One Bot's check-ins, against a server answering as the API's check-ins do: the row says how often
 * and when it runs next whatever the focus and links to the check-in's page, which says what the last
 * check-in did (a skip and why included) and what Run now did. Turn on proactivity is offered only for
 * a Bot that has none, over the person's own conversations with it, never a task's.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const NOTHING_TO_READ = "Nothing to check: connect an app this Bot can read.";
const FOCUS =
  "I must decide this week whether to trial the TypeScript 7.1 Beta in my apps. Each check-in, search the web for the announcement and raise one next step.";

type LastRun = {
  outcome: "running" | "quiet" | "raised" | "failed" | "skipped";
  trigger: "schedule" | "run_now";
  skipReason: string | null;
  why: string | null;
  itemsRaised: number;
  startedAt: string;
  finishedAt: string | null;
};

const setting = (overrides: Record<string, unknown> = {}) => ({
  id: "p1",
  botId: "expenses",
  conversationId: "own",
  focus: "",
  subject: "",
  sourceLink: null,
  enabled: true,
  intervalMinutes: 60,
  nextRunAt: new Date(Date.now() + 45 * 60_000).toISOString(),
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  createdAt: "2026-10-30T10:00:00Z",
  updatedAt: "2026-10-30T10:00:00Z",
  lastRun: null as LastRun | null,
  ...overrides,
});

let settings: ReturnType<typeof setting>[] = [];
/** What `POST .../run` answers, and the last check-in it leaves behind for the next read. */
let runAnswer: Record<string, unknown> = { queued: true };
let afterRun: LastRun | null = null;
const writes: string[] = [];
/** The Bots the list answers: OpenBot's own by default. */
let listedBots: Record<string, unknown>[] = [];

const channel = (id: string, summary: string, task: boolean) => ({
  id,
  name: "Expenses",
  agentIds: ["expenses"],
  threadId: `thread-${id}`,
  active: true,
  lastMessageAt: "2026-10-30T10:00:00Z",
  summary,
  lastMessage: null,
  lastMessageAgentId: null,
  createdAt: "2026-10-30T10:00:00Z",
  pinned: false,
  lastReadAt: null,
  task,
});

function serving() {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (method !== "GET") writes.push(`${method} ${path}`);
    if (path === `${CHECK_INS_PATH}/p1/run` && method === "POST") {
      if (afterRun)
        settings = settings.map((row) => ({ ...row, lastRun: afterRun }));
      return Response.json(runAnswer);
    }
    if (method === "DELETE") return new Response(null, { status: 204 });
    if (pathOf(path) === CHECK_INS_PATH)
      return Response.json({
        checkIns: settings,
        allowed: true,
        nextCursor: null,
      });
    if (path === PREFERENCES_PATH)
      return preferencesResponse({
        preferences: {
          messageListEmphasis: "thread",
          selfHostBannerDismissed: true,
          narration: null,
          skin: "openbot",
          proactive: "on",
        },
      });
    if (path.split("?")[0] === CONVERSATIONS_PATH)
      return Response.json(
        conversationPage([
          channel("own", "Expense reports", false),
          channel("task", "Deno 2.9.8 Upgrade Review", true),
        ]),
      );
    const bots = answerBotsList(input, init, { visible: listedBots });
    if (bots) return bots;
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  settings = [setting()];
  runAnswer = { queued: true };
  afterRun = null;
  listedBots = [{ id: "expenses", name: "Expenses", endpoint: null }];
  serving();
  // The app's one cache, which Run now's answer refreshes, as it does in the app.
  queryClient.clear();
});

/** Drawn under a router: a row is a link to its page, and the page has a back link. */
function inRouter(node: React.ReactNode) {
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => node,
      }),
    ]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const draw = () => inRouter(<ProactiveResearchSettings agentId="expenses" />);
/** The check-in's own page, as its row's link opens it. */
const page = () => inRouter(<CheckInRoutePage checkInId="p1" />);

test("the row leads with how often, that it tells you, and when, whatever the focus, and the focus follows on one line", async () => {
  settings = [setting({ focus: FOCUS })];
  const view = draw();
  const row = await view.findByRole("link", { name: /Expenses/ });
  const lines = [...row.querySelectorAll("[data-slot=item-description]")];
  // When it looks next in the words a routine's page uses, never a raw date and time.
  expect(lines[0]?.textContent).toBe(
    "Every hour · Tells you · Next check in 45 minutes",
  );
  const focus = lines.find((line) => line.textContent?.includes(FOCUS));
  expect(focus?.textContent).toBe(`Looks for: ${FOCUS}`);
  expect(focus?.className).toContain("line-clamp-1");
});

test("a skipped check-in says why on the row and on its page", async () => {
  settings = [
    setting({
      lastRun: {
        outcome: "skipped",
        trigger: "schedule",
        skipReason: "no_sources",
        why: NOTHING_TO_READ,
        itemsRaised: 0,
        startedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        finishedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      },
    }),
  ];
  const view = draw();
  const row = await view.findByRole("link", { name: /Expenses/ });
  expect(
    within(row).getByText(`Skipped 5 minutes ago. ${NOTHING_TO_READ}`),
  ).toBeTruthy();
  expect(row.getAttribute("href")).toBe("/routines/check-ins/p1");
  cleanup();
  const details = page();
  expect(
    await details.findByText(`Skipped 5 minutes ago. ${NOTHING_TO_READ}`),
  ).toBeTruthy();
});

test("Run now skipped at once says why on the page, never nothing", async () => {
  runAnswer = { queued: false, skipped: "no_sources", why: NOTHING_TO_READ };
  afterRun = {
    outcome: "skipped",
    trigger: "run_now",
    skipReason: "no_sources",
    why: NOTHING_TO_READ,
    itemsRaised: 0,
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
  };
  const view = page();
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("button", { name: /^Run now/ }));
  expect(writes).toEqual([`POST ${CHECK_INS_PATH}/p1/run`]);
  expect(
    await view.findByText(`Skipped just now. ${NOTHING_TO_READ}`),
  ).toBeTruthy();
});

test("Run now queued says it is on its way, and a check-in that ran says what it found", async () => {
  settings = [
    setting({
      lastRun: {
        outcome: "raised",
        trigger: "schedule",
        skipReason: null,
        why: null,
        itemsRaised: 2,
        startedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        finishedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
      },
    }),
  ];
  const view = page();
  const user = userEvent.setup({ document });
  expect(
    await view.findByText("Checked 2 hours ago. Found 2 things for you."),
  ).toBeTruthy();
  await user.click(view.getByRole("button", { name: /^Run now/ }));
  expect(
    await view.findByText("Queued. It looks within a minute."),
  ).toBeTruthy();
});

test("Turn on proactivity is offered only for a Bot without them, and lists its own conversations, never a task's", async () => {
  const on = draw();
  await on.findByRole("link", { name: /Expenses/ });
  expect(on.queryByRole("button", { name: "Turn on proactivity" })).toBeNull();
  cleanup();
  queryClient.clear();

  settings = [];
  const off = draw();
  const user = userEvent.setup({ document });
  const [turnOn] = await off.findAllByRole("button", {
    name: "Turn on proactivity",
  });
  await user.click(turnOn as HTMLElement);
  await user.click(await off.findByRole("combobox", { name: "Conversation" }));
  await waitFor(() =>
    expect(
      off.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(["Expenses: Expense reports"]),
  );
});

test("Remove asks first, and only then removes the check-in", async () => {
  const view = page();
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("button", { name: /^Remove proactive check/ }),
  );
  const confirm = await view.findByRole("dialog", {
    name: "Remove this proactive check?",
  });
  expect(writes).toEqual([]);
  await user.click(within(confirm).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(writes).toEqual([`DELETE ${CHECK_INS_PATH}/p1`]));
});

test("the check-in's switch and Remove are rows of its actions, not in the header", async () => {
  const view = page();
  const remove = await view.findByRole("button", {
    name: /^Remove proactive check/,
  });
  const header = view.getByRole("heading", { level: 1 }).closest("header");
  expect(header?.querySelector('[role="switch"]')).toBeNull();
  const actions = view
    .getByRole("switch", { name: "Proactivity on" })
    .closest('[data-slot="page-rows"]');
  expect(remove.closest('[data-slot="page-rows"]')).toBe(actions);
  expect(actions?.lastElementChild).toBe(remove);
});

const OWN_AGENT =
  "OpenBot can't stop that agent's own tools from making changes. Anything it raises still needs your approval.";

test("a connected Bot's check-in says it looks with its own agent, and that what it raises still needs approval", async () => {
  listedBots = [
    {
      id: "expenses",
      name: "Expenses",
      endpoint: "https://agents.example.com/expenses",
    },
  ];
  const view = page();
  expect(await view.findByText("Looks with its own agent")).toBeTruthy();
  expect(view.getByText(OWN_AGENT)).toBeTruthy();
  // Run now no longer promises it only reads: OpenBot can't hold that agent's own tools to it.
  expect(
    view.getByText("Looks now, instead of waiting for the next time."),
  ).toBeTruthy();
});

test("a check-in on OpenBot's own Bot says nothing of another agent, and Run now only reads", async () => {
  const view = page();
  // Once the Bot is read, so the page knows where it runs.
  await view.findByRole("heading", {
    level: 1,
    name: "Expenses's proactivity",
  });
  expect(
    view.getByText(
      "Looks now, instead of waiting for the next time. It only reads.",
    ),
  ).toBeTruthy();
  expect(view.queryByText("Looks with its own agent")).toBeNull();
  expect(view.queryByText(OWN_AGENT)).toBeNull();
});
