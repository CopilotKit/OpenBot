import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { environmentManager, QueryClientProvider } from "@tanstack/react-query";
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
import { RunPausedCard } from "@/components/decisions/run-paused-card";
import { BillingPage } from "@/components/org-pages/billing-page";
import { MonthlySpendPage } from "@/components/org-pages/monthly-spend-page";
import { UsageDays } from "@/components/org-pages/usage-days";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type {
  OrganizationPlan,
  TokenUsageReport,
} from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { botSpendQueryOptions } from "@/lib/bot-spend/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { planKeys } from "@/lib/plan/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * The organization's pages in the new design, as a person uses them: Billing's trial meter and the
 * plan's one action for an admin, who manages it for a member, and the page going to Organization
 * with the new design off; Usage's chart moved through with the keyboard; the "Keep going?" card's
 * radio group and the button named for the answer picked; Monthly spend's rows.
 *
 * The app's own components and its one query client, with the server's answers in the shapes the
 * spec gives them.
 */

const ORG = "default";
const ADD_CARD = `/api/auth/hosted/checkout?organizationId=${ORG}`;
const BILLING = "https://pay.example/session/abc";

let plan: OrganizationPlan;
let role = "owner";

/** The page's queries, once the test's document is there. */
const page = () => within(document.body);

const originalFetch = global.fetch;
let wasServer = true;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  wasServer = environmentManager.isServer();
  environmentManager.setIsServer(() => false);
});
afterAll(async () => {
  await settleReactWork();
  setCurrentOrganization(undefined);
  document.documentElement.removeAttribute("data-redesign");
  environmentManager.setIsServer(() => wasServer);
  GlobalRegistrator.unregister();
});

/** What the app has read before any of these screens draws, kept fresh for the test. */
function seed() {
  const keep = (key: readonly unknown[], data: unknown) => {
    queryClient.setQueryDefaults(key, { staleTime: Number.POSITIVE_INFINITY });
    queryClient.setQueryData(key, data);
  };
  keep(deploymentKeys.capabilities(), {
    edition: "team",
    tokenUsage: true,
    hostedSignIn: true,
  });
  keep(deploymentKeys.botAdmin(ORG), true);
  keep(authKeys.currentUser(), {
    id: "ana",
    email: "ana@example.com",
    name: "Ana Lopez",
    role,
  });
  keep(organizationKeys.mine(), {
    currentId: ORG,
    organizations: [{ id: ORG, name: "Acme", role }],
  });
  keep(planKeys.current(), plan);
}

beforeEach(() => {
  queryClient.clear();
  role = "owner";
  document.documentElement.setAttribute("data-redesign", "");
  setCurrentOrganization(ORG);
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(String(input), "http://openbot.invalid/");
      if (url.pathname.endsWith("/plan/price"))
        return Response.json({ price: null });
      return Response.json({ members: [], bots: [], nextCursor: null });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  global.fetch = originalFetch;
});

/** A screen at "/", with the Organization page's address beside it to go to. */
function open(page: ReactNode) {
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => <>{page}</>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/settings/organization",
        component: () => <p>Organization page</p>,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/admin",
        component: () => <p>Admin page</p>,
      }),
    ]),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return router;
}

const trial: OrganizationPlan = {
  required: true,
  status: "free",
  freeRunsUsedPercent: 42,
  freeRunsUsed: 212,
  freeRunsLimit: 500,
  trialEndsAt: null,
  renewsAt: null,
  addCardUrl: null,
  billingUrl: BILLING,
  cardOnFile: false,
};

test("Billing: the trial's runs as a meter, the runs left and the gauge lit to match; the card added on the payment page", async () => {
  plan = trial;
  seed();
  open(<BillingPage />);
  const meter = await page().findByRole("meter", { name: "Trial runs used" });
  expect(meter.getAttribute("aria-valuenow")).toBe("212");
  expect(meter.getAttribute("aria-valuemax")).toBe("500");
  expect(page().getByText("288 runs left")).toBeTruthy();
  // 212 of 500 is 34 of the gauge's 80 rays.
  expect(document.querySelector(".org-gauge")?.getAttribute("data-lit")).toBe(
    "34",
  );
  expect(
    document.querySelectorAll('.org-gauge path[data-lit="true"]').length,
  ).toBe(34);
  // No card is needed yet, so the plan row offers no card button; the Payment method row does.
  const add = page().getByRole("link", { name: "Add a card" });
  expect(add.getAttribute("href")?.startsWith(BILLING)).toBe(true);
  expect(add.closest('[data-row="payment-method"]')).toBeTruthy();
  expect(page().getByRole("link", { name: /Invoices/ })).toBeTruthy();
  expect(page().getByRole("link", { name: "View usage" })).toBeTruthy();
});

test("Billing: once Bots wait for a card, the plan's one action adds it, and the card row offers nothing twice", async () => {
  plan = {
    required: true,
    status: "none",
    freeRunsUsedPercent: 100,
    freeRunsAllowance: 500,
    trialEndsAt: null,
    renewsAt: null,
    addCardUrl: ADD_CARD,
    billingUrl: BILLING,
    cardOnFile: false,
  };
  seed();
  open(<BillingPage />);
  const add = await page().findByRole("link", { name: "Add a card" });
  expect(add.getAttribute("href")).toBe(ADD_CARD);
  expect(add.closest('[data-slot="plan-options"]')).toBeTruthy();
  expect(page().getAllByRole("link", { name: "Add a card" }).length).toBe(1);
  // Used up: every ray lit.
  expect(document.querySelector(".org-gauge")?.getAttribute("data-lit")).toBe(
    "80",
  );
});

test("Billing: a member sees who manages the plan and no way to pay", async () => {
  role = "member";
  plan = { ...trial, billingUrl: null };
  seed();
  open(<BillingPage />);
  expect(await page().findByText("Managed by Acme")).toBeTruthy();
  expect(page().queryByRole("link", { name: "Add a card" })).toBeNull();
  expect(page().getByRole("link", { name: /Your usage/ })).toBeTruthy();
});

test("Billing: with the new design off, the address goes to the Organization page", async () => {
  document.documentElement.removeAttribute("data-redesign");
  plan = trial;
  seed();
  const router = open(<BillingPage />);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/settings/organization"),
  );
});

function day(start: string, totalTokens: number) {
  return {
    start,
    totals: {
      requests: totalTokens ? 1 : 0,
      unreportedRequests: 0,
      inputTokens: totalTokens,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens,
    },
    groups: [],
    otherTokens: 0,
  };
}

test("Usage: one Tab stop in the chart, the arrow keys, Home and End move it, and the day read out follows", async () => {
  const periods = [
    day("2026-12-25", 100),
    day("2026-12-26", 0),
    day("2026-12-27", 400),
    day("2026-12-28", 50),
  ];
  const report: TokenUsageReport = {
    from: "2026-12-25",
    to: "2026-12-28",
    people: 1,
    totals: day("2026-12-25", 550).totals,
    periods,
    groups: [],
    nextCursor: null,
  };
  render(<UsageDays interval="day" onInterval={() => {}} report={report} />);
  const chart = page().getByRole("group", { name: /Daily tokens/ });
  const bars = [...chart.querySelectorAll("button")];
  expect(bars.map((bar) => bar.tabIndex)).toEqual([-1, -1, -1, 0]);
  const read = () =>
    document.querySelector('[data-slot="usage-read"]')?.textContent ?? "";
  expect(read()).toContain("50 tokens");

  act(() => bars[3]!.focus());
  fireEvent.keyDown(chart, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(bars[2]!);
  expect(bars.map((bar) => bar.tabIndex)).toEqual([-1, -1, 0, -1]);
  expect(read()).toContain("400 tokens");
  // The tallest bar fills the chart; the others are a share of it.
  expect(bars[2]!.style.getPropertyValue("--height")).toBe("100.00%");
  expect(bars[0]!.style.getPropertyValue("--height")).toBe("25.00%");

  fireEvent.keyDown(chart, { key: "Home" });
  expect(document.activeElement).toBe(bars[0]!);
  expect(read()).toContain("100 tokens");
  fireEvent.keyDown(chart, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(bars[0]!);
  fireEvent.keyDown(chart, { key: "End" });
  expect(document.activeElement).toBe(bars[3]!);
  expect(bars[3]!.getAttribute("aria-label")).toContain("50 tokens");
});

test("Keep going?: the answers are a radio group, the button is named for the one picked, and it sends that one", async () => {
  const answers: string[] = [];
  render(
    <RunPausedCard
      args={{
        reason: "cost_limit",
        verdict: "progressing",
        summary: "12 of 19 reports checked.",
        steps: 14,
      }}
      onAnswer={(choice) => answers.push(choice)}
    />,
  );
  expect(page().getByText("14 steps · Spending limit reached")).toBeTruthy();
  expect(page().getByRole("heading", { name: "Keep going?" })).toBeTruthy();
  const keep = page().getByRole("radio", { name: /Keep going/ });
  const stop = page().getByRole("radio", { name: /Stop here/ });
  expect((keep as HTMLInputElement).checked).toBe(true);
  expect(page().getByRole("button", { name: "Keep going" })).toBeTruthy();

  fireEvent.click(stop);
  expect((stop as HTMLInputElement).checked).toBe(true);
  const send = page().getByRole("button", { name: "Stop here" });
  fireEvent.click(send);
  expect(answers).toEqual(["stop"]);
});

test("Keep going?: answered, it says how in one line and asks nothing more", () => {
  render(
    <RunPausedCard
      answered="keep_going"
      args={{
        reason: "step_limit",
        verdict: "progressing",
        summary: "Halfway through.",
        steps: 1,
      }}
    />,
  );
  expect(page().getByText("1 step")).toBeTruthy();
  expect(page().queryByRole("radio")).toBeNull();
  expect(page().getByRole("status").textContent).toContain("Keep going");
});

test("Monthly spend: each Bot's spend this month against its limit, and At limit on one that reached it", async () => {
  seed();
  const bots = [
    { id: "b1", name: "Research", avatarSeed: "research" },
    { id: "b2", name: "Support", avatarSeed: "support" },
  ];
  queryClient.setQueryDefaults(["bot-spend"], {
    staleTime: Number.POSITIVE_INFINITY,
  });
  queryClient.setQueryDefaults(
    agentListQueryOptions(false, "organization").queryKey,
    { staleTime: Number.POSITIVE_INFINITY },
  );
  queryClient.setQueryData(
    agentListQueryOptions(false, "organization").queryKey,
    bots as never,
  );
  const spend = (botId: string, spentUsd: number, state: string) => ({
    botId,
    monthlyLimitUsd: 50,
    spentUsd,
    unpricedRequests: 0,
    periodStart: "2026-12-01T00:00:00Z",
    resetsAt: "2027-01-01T00:00:00Z",
    warnAt: 0.85,
    state,
    canChange: true,
    changed: null,
  });
  queryClient.setQueryData(
    botSpendQueryOptions("b1").queryKey,
    spend("b1", 12.4, "under"),
  );
  queryClient.setQueryData(
    botSpendQueryOptions("b2").queryKey,
    spend("b2", 50.2, "reached"),
  );
  open(<MonthlySpendPage />);
  const research = await page().findByRole("link", { name: /Research/ });
  expect(research.textContent).toContain("$12.40 of $50.00");
  expect(research.textContent).not.toContain("At limit");
  const support = page().getByRole("link", { name: /Support/ });
  expect(support.textContent).toContain("At limit");
  expect(support.getAttribute("href")).toBe("/bot-admin/b2");
});
