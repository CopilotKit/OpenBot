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
import { RoutineRow } from "@/components/routines/routine-row";
import { CheckInRoutePage } from "@/components/suggestions/check-in-page";
import { ProactiveResearchSettings } from "@/components/suggestions/proactive-panel";
import type { ProactiveSetting } from "@/lib/proactive";
import { queryClient } from "@/query-client";
import {
  ME_PATH,
  meResponse,
  PREFERENCES_PATH,
  preferencesResponse,
} from "./accounts-api";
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
  stopReason?: string | null;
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
/** Whether an admin lets this person's Bots be proactive, and the person's own switch for all of them. */
let allowed = true;
let own: "on" | "off" = "on";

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
        allowed,
        nextCursor: null,
      });
    // Who is signed in: their preferences are read once that is known.
    if (path === ME_PATH)
      return meResponse({
        user: { id: "me", role: "user", email: "me@example.test", name: "Me" },
      });
    if (path === PREFERENCES_PATH)
      return preferencesResponse({
        preferences: {
          messageListEmphasis: "thread",
          selfHostBannerDismissed: true,
          narration: null,
          skin: "openbot",
          proactive: own,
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
  allowed = true;
  own = "on";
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
    "Every hour · Tells you · Next check in\u00A045\u00A0minutes",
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

/*
 * FOUND IN THE PRODUCT: OpenBot stopped a check (the step limit, or a Bot that kept repeating
 * itself), and its note went to a thread the app never shows. The server answers it as `failed`
 * (the outcome is a closed list) with a `stopReason`: the row and the page say it stopped and why,
 * in the tone of what needs the person, never as a failure.
 */
const STOPPED_WHY =
  "OpenBot stopped this check at the step limit. It looks again at its next check.";

test("a check OpenBot stopped says it stopped and why on the row and on its page, never as a failure", async () => {
  settings = [
    setting({
      lastStatus: "stopped",
      lastError: STOPPED_WHY,
      lastRun: {
        outcome: "failed",
        trigger: "schedule",
        skipReason: null,
        stopReason: "step_limit",
        why: STOPPED_WHY,
        itemsRaised: 1,
        startedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        finishedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      },
    }),
  ];
  const view = draw();
  const row = await view.findByRole("link", { name: /Expenses/ });
  const line = row.querySelector("[data-last-check]") as HTMLElement;
  expect(line.dataset.lastCheck).toBe("stopped");
  expect(line.textContent).toContain(STOPPED_WHY);
  expect(line.textContent).toMatch(/^Stopped /);
  expect(line.className).toContain("text-warning");
  expect(line.className).not.toContain("text-destructive");
  cleanup();

  const details = page();
  await details.findByText(new RegExp(STOPPED_WHY));
  const said = details.container.querySelector(
    "[data-last-check]",
  ) as HTMLElement;
  expect(said.dataset.lastCheck).toBe("stopped");
  expect(said.textContent).toMatch(/^Stopped /);
  expect(said.className).toContain("text-warning");
  expect(said.className).not.toContain("text-destructive");
});

test("a check that couldn't finish still says so as a failure", async () => {
  settings = [
    setting({
      lastStatus: "error",
      lastRun: {
        outcome: "failed",
        trigger: "schedule",
        skipReason: null,
        stopReason: null,
        why: "Gmail didn't answer.",
        itemsRaised: 0,
        startedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        finishedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      },
    }),
  ];
  const details = page();
  await details.findByText(/Gmail didn't answer\./);
  const said = details.container.querySelector(
    "[data-last-check]",
  ) as HTMLElement;
  expect(said.dataset.lastCheck).toBe("failed");
  expect(said.className).toContain("text-destructive");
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

/** A proactive check as the Routines page and a Bot's page draw it, in the shared routine row. */
const routineRow = (overrides: Record<string, unknown> = {}) =>
  inRouter(
    <RoutineRow
      row={{
        kind: "check-in",
        id: "p1",
        agentId: "expenses",
        checkIn: setting(overrides) as unknown as ProactiveSetting,
      }}
    />,
  );

/*
 * The Chief of Staff's schedule is the one that counts for the Bots that report to it (David,
 * 2026-12-09): a check-in that follows it shows no how often of its own, which would do nothing, but
 * says whose schedule it looks on and links to where that is changed. Its row says the same.
 */
test("a check-in whose Bot reports to the Chief of Staff looks on its schedule: no Select of its own, and a way to change it", async () => {
  settings = [setting({ followsChiefOfStaff: true })];
  const details = page();
  const change = await details.findByRole("button", { name: "Change" });
  expect(change.getAttribute("href")).toBe("/chief-of-staff/settings/schedule");
  expect(details.queryByRole("combobox", { name: "How often" })).toBeNull();
  // The words the app's how-to guide names for this row.
  expect(
    change
      .closest("[data-follows-chief-of-staff]")
      ?.textContent?.includes("On your Chief of Staff's schedule"),
  ).toBe(true);
  cleanup();

  const list = draw();
  const row = await list.findByRole("link", { name: /Expenses/ });
  expect(row.querySelector("[data-slot=item-description]")?.textContent).toBe(
    "On your Chief of Staff's schedule · Tells you · Next check in\u00A045\u00A0minutes",
  );
  cleanup();

  const routine = routineRow({ followsChiefOfStaff: true });
  expect(
    await routine.findByText(/^Checks on your Chief of Staff's schedule · /),
  ).toBeTruthy();
});

test("a check-in from a server that predates Chief of Staff schedules keeps its own how often", async () => {
  // `setting()` sends no followsChiefOfStaff, as such a server answers.
  const details = page();
  expect(
    await details.findByRole("combobox", { name: "How often" }),
  ).toBeTruthy();
  expect(details.queryByRole("button", { name: "Change" })).toBeNull();
  cleanup();

  const routine = routineRow();
  expect(await routine.findByText(/^Checks every hour · /)).toBeTruthy();
});

/*
 * The admin switched proactivity off for everybody. The Routines page still said "Checks every hour ·
 * Next run in 52 minutes" with the switch on, and the check-in's page said "It looks on its own" under
 * a switch that was on: every place that shows a Bot's proactivity says it is off, the admin's switch
 * locks the check's own off as the person's switch in Notifications is, and nothing promises a run.
 */
test("while an admin has proactivity off, a check's routine row and its page say so, and its switch is off and locked", async () => {
  allowed = false;
  const row = routineRow();
  expect(
    await row.findByText("Turned off by your admin · Checks every hour"),
  ).toBeTruthy();
  expect(row.queryByText(/Next run/)).toBeNull();
  const rowSwitch = row.getByRole("switch", { name: "Everything it reads" });
  expect(rowSwitch.getAttribute("aria-checked")).toBe("false");
  expect(rowSwitch.hasAttribute("data-disabled")).toBe(true);
  cleanup();

  const details = page();
  expect(await details.findByText("Turned off by your admin")).toBeTruthy();
  expect(
    details.getByText(
      "It looks again once your admin turns proactivity back on.",
    ),
  ).toBeTruthy();
  expect(
    details.queryByText(
      "It looks on its own, and tells you when something needs you.",
    ),
  ).toBeNull();
  const pageSwitch = details.getByRole("switch", { name: "Proactivity on" });
  expect(pageSwitch.getAttribute("aria-checked")).toBe("false");
  expect(pageSwitch.hasAttribute("data-disabled")).toBe(true);
  expect(writes).toEqual([]);
});

test("while the person has proactivity off for all their Bots, a check's row and page say so, and its own switch stays theirs", async () => {
  own = "off";
  const row = routineRow();
  expect(
    await row.findByText("Off for all your Bots · Checks every hour"),
  ).toBeTruthy();
  expect(row.queryByText(/Next run/)).toBeNull();
  const rowSwitch = row.getByRole("switch", { name: "Everything it reads" });
  expect(rowSwitch.getAttribute("aria-checked")).toBe("true");
  expect(rowSwitch.hasAttribute("data-disabled")).toBe(false);
  cleanup();

  const details = page();
  expect(
    await details.findByText(
      "It looks again once you turn proactivity back on in your Chief of Staff's settings.",
    ),
  ).toBeTruthy();
});
