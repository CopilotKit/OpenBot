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
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { NewBotSheet } from "@/components/agents/new-bot-sheet";
import { WaitingForYou } from "@/components/approvals/waiting";
import { BillingLayer } from "@/components/licence/billing-bar";
import { CardNeededDialog } from "@/components/plan/card-needed-dialog";
import { GoalPage } from "@/components/responsibilities/goal-page";
import { NewRoutinePage } from "@/components/routines/new-routine-page";
import { RoutineBox } from "@/components/routines/routine-box";
import { RoutinePage } from "@/components/routines/routine-page";
import type { Billing } from "@/lib/api/generated/model";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { hideCardNeeded } from "@/lib/plan/card-needed";
import type { ResponsibilityRecord } from "@/lib/responsibilities";
import type { RoutineRecord } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/*
 * WHILE OPENBOT IS READ-ONLY, A PRESS THAT STARTS A BOT SAYS WHY IT IS OFF AND SENDS NOTHING, and one that
 * stops or refuses something works as always. The app's own screens and dialog, against a server that says
 * the plan is locked and records every write. `work-stops-while-read-only.test.ts` holds that every such
 * screen asks; this is what a person meets when they press.
 */

const ORG = "/api/v2/organizations/default";
let locked = true;
const writes: string[] = [];

const billing = (): Billing => ({
  status: locked ? "locked" : "none",
  since: "2026-12-14T09:00:00.000Z",
  asOf: null,
  trialEndsAt: null,
  trialDaysLeft: null,
  locksAt: null,
  daysUntilLock: null,
  lockReason: locked ? "payment_failed" : null,
  canPay: true,
  billingUrl: "http://localhost/api/auth/hosted/billing",
  connected: true,
  noticeDue: false,
  cardExpiresOn: null,
});

const request = {
  id: "request-1",
  status: "pending",
  createdAt: "2026-12-28T22:00:00Z",
  action: {
    actorId: "me",
    botId: "assistant",
    toolRef: "computer_write_file",
    effect: "write",
    scope: "workspace",
    threadId: "thread-1",
    runId: "run-1",
    toolCallId: "call-1",
    actionDigest: "digest-1",
    args: { path: "notes.md" },
    target: null,
    policy: {
      behaviour: "ask",
      source: "personal_rule",
      reason: "A rule asks before this kind of action.",
    },
  },
};

const originalFetch = globalThis.fetch;
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => {
  locked = true;
  writes.length = 0;
  queryClient.clear();
  setCurrentOrganization("default");
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const { pathname } = new URL(String(input), "http://localhost");
      const method = init?.method ?? "GET";
      if (method !== "GET" && !pathname.endsWith("/billing/refresh"))
        writes.push(`${method} ${pathname}`);
      if (pathname.startsWith(`${ORG}/billing`))
        return Response.json(billing());
      if (pathname === `${ORG}/plan`)
        return Response.json({
          required: true,
          status: locked ? "past_due" : "active",
          trialEndsAt: null,
          renewsAt: null,
          addCardUrl: null,
        });
      const approvals = approvalInboxResponse(String(input), {
        enabled: false,
        rules: [],
        teamRules: [],
        questions: [],
        requests: [request],
      });
      if (approvals) return approvals;
      const bots = answerBotsList(String(input), init, {
        visible: [{ id: "assistant", name: "General Assistant" }],
      });
      return (
        bots ??
        Response.json({ status: 404, code: "NOT_FOUND" }, { status: 404 })
      );
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  hideCardNeeded();
  await settleReactWork();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  setCurrentOrganization(undefined);
  await GlobalRegistrator.unregister();
});

const routine = (enabled: boolean): RoutineRecord => ({
  id: "routine-1",
  botId: "assistant",
  schedule: "Weekdays at 09:00",
  cron: "0 9 * * 1-5",
  timezone: "UTC",
  instruction: "Check the queue.",
  title: "Morning queue check",
  conversation: { id: "c1", name: null, title: "Queue", gone: false },
  enabled,
  nextRunAt: "2999-01-01T09:00:00.000Z",
  lastRun: null,
  goalId: null,
  createdAt: "2026-11-10T08:00:00Z",
});
const goal = (status: "active" | "paused"): ResponsibilityRecord => ({
  id: "goal-1",
  botId: "assistant",
  conversationId: "c1",
  threadId: "t1",
  title: "Watch the queue",
  instruction: "Tell me when the queue backs up.",
  successCriteria: "The queue is empty.",
  status,
  progress: "",
  lastResult: null,
  subscriptions: [],
  recurring: false,
  endsWhenMet: false,
  createdAt: "2026-11-10T10:00:00Z",
  updatedAt: "2026-11-10T10:00:00Z",
  completedAt: null,
});

async function open(screen: ReactNode) {
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => (
          <BillingLayer>
            {screen}
            <CardNeededDialog />
          </BillingLayer>
        ),
      }),
    ]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  if (locked)
    // A sheet that is open hides the page it stands over from a screen reader.
    await view.findByRole("complementary", { hidden: true, name: "Payment" });
  return view;
}
type View = Awaited<ReturnType<typeof open>>;

/** Pressed, it says why in the dialog with the way to pay, and nothing was sent. */
async function saysWhy(view: View, press: HTMLElement) {
  fireEvent.click(press);
  const why = within(await view.findByRole("dialog"));
  expect(
    why.getByRole("link", { name: "Update your card" }).getAttribute("href"),
  ).toBe("http://localhost/api/auth/hosted/billing");
  expect(writes).toEqual([]);
  fireEvent.click(why.getByRole("button", { name: "Not now" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
}

const back = { to: "/" } as const;

test.each([
  [
    "a routine",
    () => <RoutinePage back={back} routine={routine(true)} />,
    /now$/,
  ],
  [
    "a goal",
    () => <GoalPage back={back} routines={[]} goal={goal("active")} />,
    /^Run now/,
  ],
] as const)("Run now on %s", async (_what, screen, name) => {
  const view = await open(screen());
  const press = view.getByRole("button", { name });
  // Said to be off, and still there for a keyboard to reach.
  expect(press.getAttribute("aria-disabled")).toBe("true");
  expect(press.hasAttribute("disabled")).toBeFalse();
  await saysWhy(view, press);

  // Paid: the same button starts it.
  locked = false;
  await act(() =>
    queryClient.invalidateQueries({ queryKey: ["licence", "billing"] }),
  );
  await waitFor(() => expect(press.hasAttribute("aria-disabled")).toBeFalse());
  fireEvent.click(press);
  await waitFor(() => expect(writes).toHaveLength(1));
});

test.each([
  [
    "routine",
    (on: boolean) => <RoutinePage back={back} routine={routine(on)} />,
  ],
  [
    "goal",
    (on: boolean) => (
      <GoalPage
        back={back}
        routines={[]}
        goal={goal(on ? "active" : "paused")}
      />
    ),
  ],
] as const)("a %s can be turned off, and not on", async (_what, screen) => {
  const paused = await open(screen(false));
  await saysWhy(paused, paused.getByRole("switch"));
  cleanup();

  const running = await open(screen(true));
  fireEvent.click(running.getByRole("switch"));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(running.queryByRole("dialog")).toBeNull();
});

test("an example of a routine is off with the box it fills, and fills it once paid", async () => {
  const example = "Brief me every weekday at 9";
  const view = await open(<RoutineBox bots={undefined} examples={[example]} />);
  const press = view.getByRole("button", { name: example });
  expect(press.getAttribute("aria-disabled")).toBe("true");
  await saysWhy(view, press);

  locked = false;
  await act(() =>
    queryClient.invalidateQueries({ queryKey: ["licence", "billing"] }),
  );
  await waitFor(() => expect(press.hasAttribute("aria-disabled")).toBeFalse());
  fireEvent.click(press);
  await waitFor(() =>
    expect(view.getByRole("textbox").textContent).toContain(example),
  );
  expect(view.queryByRole("dialog")).toBeNull();
});

test("a Bot's request can be denied, and not allowed", async () => {
  const view = await open(<WaitingForYou agentId="assistant" />);
  const answer = (choice: string) =>
    waitFor(() => {
      const found = view.container.querySelector<HTMLElement>(
        `[data-decision="${choice}"]`,
      );
      if (!found) throw new Error(`no ${choice}`);
      return found;
    });
  await saysWhy(view, await answer("allow_once"));
  fireEvent.click(await answer("deny"));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(view.queryByRole("dialog")).toBeNull();
});

test.each([
  [
    "a new Bot, or one that is connected",
    () => <NewBotSheet onClose={() => {}} onCreated={() => {}} open />,
  ],
  ["a new routine", () => <NewRoutinePage />],
] as const)(
  "%s: why, in place of a form nobody could finish",
  async (_what, screen) => {
    const view = await open(screen());
    const note = await view.findByRole("note", { hidden: true });
    within(note).getByRole("link", { hidden: true, name: "Update your card" });
    expect(view.queryAllByRole("textbox", { hidden: true })).toHaveLength(0);
    expect(writes).toEqual([]);
  },
);
