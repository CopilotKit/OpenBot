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
import { BillEstimatePage } from "@/components/org-pages/bill-estimate-page";
import { BillingPage } from "@/components/org-pages/billing-page";
import { MonthlySpendPage } from "@/components/org-pages/monthly-spend-page";
import { RunUsagePage } from "@/components/org-pages/run-usage-page";
import { UsageDays } from "@/components/org-pages/usage-days";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type {
  OrganizationPlan,
  OrganizationSeatPrice,
  RunUsage,
  TokenUsageReport,
} from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { botSpendQueryOptions } from "@/lib/bot-spend/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { planKeys } from "@/lib/plan/queries";
import { PRICING_URL } from "@/lib/plan/words";
import { queryClient } from "@/query-client";
import { Route as Usage } from "@/routes/_authed/settings/usage";
import { Route as Tokens } from "@/routes/_authed/settings/usage_.tokens";
import { THREE_SEATS } from "./seat-price-list";
import { settleReactWork } from "./settle-react-work";

/**
 * The organization's pages in the new design, as a person uses them: Billing's trial meter and the
 * plan's one action for an admin, who manages it for a member, and the page going to Organization
 * with the new design off; Usage's runs, the whole organization's for an admin and a person's own
 * for anyone else; the tokens chart moved through with the keyboard; the "Keep going?" card's radio
 * group and the button named for the answer picked; Monthly spend's rows.
 *
 * The app's own components and its one query client, with the server's answers in the shapes the
 * spec gives them.
 */

const ORG = "default";
const ADD_CARD = `/api/auth/hosted/checkout?organizationId=${ORG}`;
const BILLING = "https://pay.example/session/abc";

let plan: OrganizationPlan;
let role = "owner";
/** Whether the server keeps token counts (`tokenUsage`); every OpenBot counts runs. */
let tokenUsage = true;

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
    tokenUsage,
    hostedSignIn: true,
  });
  keep(
    deploymentKeys.redesign(ORG),
    document.documentElement.hasAttribute("data-redesign"),
  );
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

/** How the server answers the run counts: everybody's, or the caller's own (`person=me`). */
let runUsageAnswer: (person: string | null, days: number) => Response;
/** Every run-count read, as `everyone` or `me`. */
const runUsageReads: string[] = [];
/** The range each run-count read asked for, in days. */
const runUsageDays: number[] = [];

/** The plan's price as the server answers it, in cents; null where it shows none. */
let seatPrice: OrganizationSeatPrice | null = null;

beforeEach(() => {
  queryClient.clear();
  role = "owner";
  tokenUsage = true;
  seatPrice = null;
  runUsageReads.length = 0;
  runUsageDays.length = 0;
  runUsageAnswer = () =>
    Response.json({ detail: "Not found." }, { status: 404 });
  document.documentElement.setAttribute("data-redesign", "");
  setCurrentOrganization(ORG);
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(String(input), "http://openbot.invalid/");
      if (url.pathname.endsWith("/plan/price"))
        return Response.json({ price: seatPrice });
      if (url.pathname === `/api/v2/organizations/${ORG}/run-usage`) {
        const person = url.searchParams.get("person");
        runUsageReads.push(person === "me" ? "me" : "everyone");
        runUsageDays.push(Number(url.searchParams.get("days")));
        return runUsageAnswer(person, Number(url.searchParams.get("days")));
      }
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

test("Billing: a member sees what the plan costs, the pricing page where the server shows no price and the estimate where it does", async () => {
  role = "member";
  plan = { ...trial, billingUrl: null };
  seed();
  open(<BillingPage />);
  // Today's Organization page offered everyone Pricing while a plan is needed; Billing keeps it.
  const pricing = await page().findByRole("link", { name: /^Pricing/ });
  expect(pricing.getAttribute("href")).toBe(PRICING_URL);
  expect(pricing.getAttribute("target")).toBe("_blank");
  expect(pricing.closest('[data-row="pricing"]')).toBeTruthy();
  expect(page().queryByRole("link", { name: "Estimate your bill" })).toBeNull();
  cleanup();

  seatPrice = { seats: 3, monthlyCents: 1500, nextSeatCents: 550 };
  open(<BillingPage />);
  expect(
    (
      await page().findByRole("link", { name: "Estimate your bill" })
    ).getAttribute("href"),
  ).toBe("/settings/billing/estimate");
  expect(page().queryByRole("link", { name: /^Pricing/ })).toBeNull();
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

test("Estimate your bill: Billing opens it where the server prices the plan, and it shows the server's numbers as they are", async () => {
  plan = trial;
  seatPrice = { seats: 3, monthlyCents: 1500, nextSeatCents: 550 };
  seed();
  open(<BillingPage />);
  const estimate = await page().findByRole("link", {
    name: "Estimate your bill",
  });
  expect(estimate.getAttribute("href")).toBe("/settings/billing/estimate");
  cleanup();

  open(<BillEstimatePage />);
  await waitFor(() =>
    expect(
      document.querySelector('[data-slot="price-breakdown"]'),
    ).toBeTruthy(),
  );
  const breakdown = document.querySelector('[data-slot="price-breakdown"]');
  const rows = [...(breakdown?.querySelectorAll(":scope > div") ?? [])].map(
    (row) => [
      row.querySelector("dt")?.textContent,
      row.querySelector("dd")?.textContent,
    ],
  );
  expect(rows).toEqual([
    ["3 seats", "$15"],
    ["One more seat", "+$5.50"],
    ["Estimated monthly total", "$15"],
  ]);
  // No field to type a what-if into: only the server's price.
  expect(page().queryByRole("textbox")).toBeNull();
  expect(page().queryByRole("spinbutton")).toBeNull();
});

test("Estimate your bill: where the server shows no price, Billing offers the pricing page and the estimate says there is none", async () => {
  plan = trial;
  seed();
  open(<BillingPage />);
  expect(await page().findByRole("link", { name: /See pricing/ })).toBeTruthy();
  expect(page().queryByRole("link", { name: "Estimate your bill" })).toBeNull();
  cleanup();

  open(<BillEstimatePage />);
  expect(await page().findByText("No price to show")).toBeTruthy();
});

test("Estimate your bill: with no payment page yet, the server's price list still shows, and nothing offers to pay", async () => {
  // Billing isn't switched on for this organization (no `billingUrl`), but the server prices it:
  // the estimate shows the price the way a pricing page does, before any checkout.
  plan = { ...trial, billingUrl: null };
  seatPrice = THREE_SEATS.price;
  seed();
  open(<BillingPage />);
  const estimate = await page().findByRole("link", {
    name: "Estimate your bill",
  });
  expect(estimate.getAttribute("href")).toBe("/settings/billing/estimate");
  // The trial's price line is the list's first band.
  expect(
    document.querySelector('[data-slot="plan-options"]')?.textContent,
  ).toContain("$5 a seat a month for your first 5 seats");
  // Paying stays with the payment page: no Set up billing, no Billing details row.
  expect(page().queryByRole("link", { name: /Set up billing/ })).toBeNull();
  expect(document.querySelector('[data-row="billing-details"]')).toBeNull();
  cleanup();

  open(<BillEstimatePage />);
  const seats = await page().findByRole("spinbutton", { name: "Seats" });
  expect(seats).toBeInstanceOf(HTMLInputElement);
  expect(seats instanceof HTMLInputElement && seats.value).toBe("3");
  const bands = document.querySelectorAll(
    '[data-slot="price-breakdown"] [data-band]',
  );
  expect(bands.length).toBe(1);
  expect(bands[0]?.querySelector("dd")?.textContent).toBe("$15.00");
  const rates = [
    ...document.querySelectorAll('[data-slot="seat-rates"] dl > [data-rate]'),
  ].map((row) => row.querySelector("dt")?.textContent);
  expect(rates).toEqual(["1–5", "6–25", "26–100"]);
  expect(page().queryByRole("link", { name: /Set up billing/ })).toBeNull();
  expect(page().getByRole("link", { name: "Back to billing" })).toBeTruthy();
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
  expect(support.getAttribute("href")).toBe("/admin/spend/b2");
});

/** A run count as the server answers it: `total` runs over `days`, all on the last day, one Bot. */
function runCounts(days: number, total: number): RunUsage {
  const perDay = Array.from({ length: days }, (_, index) => ({
    date: `2026-12-${String(31 - days + 1 + index).padStart(2, "0")}`,
    runs: index === days - 1 ? total : 0,
  }));
  return {
    days: days === 30 ? 30 : 7,
    from: perDay[0]?.date ?? "2026-12-25",
    to: "2026-12-31",
    total,
    perDay,
    byBot: total ? [{ botId: "b1", name: "Research", runs: total }] : [],
  };
}

/** The server as it is: everybody's runs to an admin, a 403 to anyone else; anybody's own. */
function serverFor(everyone: number, mine: number, admin = true) {
  return (person: string | null, days: number) =>
    person === "me"
      ? Response.json(runCounts(days, mine))
      : admin
        ? Response.json(runCounts(days, everyone))
        : Response.json(
            { detail: "Only an administrator can do that." },
            { status: 403 },
          );
}

const total = () =>
  document.querySelector('[data-slot="usage-top"] strong')?.textContent ?? "";

test("Usage: an admin reads the whole organization's runs, and their own with Just me", async () => {
  runUsageAnswer = serverFor(120, 7);
  seed();
  open(<RunUsagePage />);
  const whose = await page().findByRole("group", { name: "Whose runs" });
  await waitFor(() => expect(total()).toBe("120 runs"));
  expect(
    within(whose)
      .getByRole("button", { name: "Everyone in Acme" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(runUsageReads).toEqual(["everyone"]);
  // It opens on the last 30 days, as the design does: asked of the server, and the option chosen.
  expect(runUsageDays).toEqual([30]);
  expect(
    page()
      .getByRole("button", { name: "30 days" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(page().getByText("Last 30 days")).toBeTruthy();
  // The day chart: one Tab stop, the last day, read out above it.
  const chart = page().getByRole("group", { name: /Daily runs/ });
  expect(chart.querySelectorAll('button[tabindex="0"]').length).toBe(1);
  expect(page().getByText("Research")).toBeTruthy();

  fireEvent.click(within(whose).getByRole("button", { name: "Just me" }));
  await waitFor(() => expect(total()).toBe("7 runs"));
  expect(runUsageReads).toEqual(["everyone", "me"]);

  expect(runUsageDays).toEqual([30, 30]);

  // 7 days reads the range again, and the picked range stays while the page is open.
  fireEvent.click(page().getByRole("button", { name: "7 days" }));
  await waitFor(() => expect(page().getByText("Last 7 days")).toBeTruthy());
  expect(runUsageDays).toEqual([30, 30, 7]);
  expect(
    page()
      .getByRole("group", { name: /Daily runs/ })
      .querySelectorAll("button").length,
  ).toBe(7);
  expect(
    page().getByRole("button", { name: "7 days" }).getAttribute("aria-pressed"),
  ).toBe("true");
});

test("Usage: a member reads only their own runs, and never asks for everybody's", async () => {
  role = "member";
  runUsageAnswer = serverFor(120, 7, false);
  seed();
  open(<RunUsagePage />);
  await waitFor(() => expect(total()).toBe("7 runs"));
  expect(page().queryByRole("group", { name: "Whose runs" })).toBeNull();
  expect(runUsageReads).toEqual(["me"]);
});

/*
 * A BOT'S COLOUR IS ONLY ITS SAVED FINISH, or its own seed's where it saved none: a Bot the list
 * doesn't hold (deleted since, or not the reader's to see) is the neutral orb, never a colour made
 * from its id, which is a colour the Bot doesn't have.
 */
test("Usage: each Bot's row is drawn in its own finish, and a Bot nobody here knows is the neutral orb", async () => {
  runUsageAnswer = (_person, days) => {
    const counts = runCounts(days, 5);
    return Response.json({
      ...counts,
      byBot: [
        { botId: "b1", name: "Research", runs: 3 },
        { botId: "b-gone", name: "Night Watch", runs: 2 },
      ],
    });
  };
  seed();
  queryClient.setQueryDefaults(
    agentListQueryOptions(false, "organization").queryKey,
    { staleTime: Number.POSITIVE_INFINITY },
  );
  queryClient.setQueryData(
    agentListQueryOptions(false, "organization").queryKey,
    [
      { id: "b1", name: "Research", avatarSeed: "research", finish: "ruby" },
    ] as never,
  );
  open(<RunUsagePage />);
  await waitFor(() => expect(total()).toBe("5 runs"));
  const orbOf = (botId: string) =>
    document.querySelector(`[data-usage-group="${botId}"] .bot-orb`);
  await waitFor(() =>
    expect(orbOf("b1")?.getAttribute("data-palette")).toBe("ruby"),
  );
  expect(
    document
      .querySelector('[data-usage-group="b1"]')
      ?.getAttribute("data-finish"),
  ).toBe("ruby");
  // Neutral: no palette, and no finish on the row for its bar to wear.
  expect(orbOf("b-gone")?.getAttribute("data-palette")).toBe("none");
  expect(
    document
      .querySelector('[data-usage-group="b-gone"]')
      ?.hasAttribute("data-finish"),
  ).toBe(false);
});

test("Usage: with the switch on, a member reads the whole organization's runs", async () => {
  role = "member";
  runUsageAnswer = serverFor(120, 7);
  seed();
  open(<RunUsagePage orgUsageForMembers />);
  await waitFor(() => expect(total()).toBe("120 runs"));
  expect(page().getByRole("group", { name: "Whose runs" })).toBeTruthy();
});

test("Usage: where the server refuses everybody's runs, the page draws the person's own and says nothing of it", async () => {
  role = "member";
  runUsageAnswer = serverFor(120, 7, false);
  seed();
  open(<RunUsagePage orgUsageForMembers />);
  await waitFor(() => expect(total()).toBe("7 runs"));
  expect(page().queryByRole("group", { name: "Whose runs" })).toBeNull();
  expect(page().queryByText(/administrator/)).toBeNull();
  expect(runUsageReads).toEqual(["everyone", "me"]);
});

/** Usage and its Tokens, drawn by their own route files (beforeLoad and component), at `at`. */
function usageRoutes(at: string) {
  const root = createRootRoute();
  const from = (path: string, options: object) => {
    const {
      id: _id,
      path: _path,
      ...own
    } = options as { id?: string; path?: string };
    return createRoute({
      ...own,
      getParentRoute: () => root,
      path,
    } as never);
  };
  const router = createRouter({
    routeTree: root.addChildren([
      from("/settings", { component: () => <p>Settings page</p> }),
      from("/settings/usage", Usage.options),
      from("/settings/usage/tokens", Tokens.options),
    ]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return router;
}

test("Usage opens on every OpenBot and shows the runs; only its Tokens need the server's token counts", async () => {
  runUsageAnswer = serverFor(120, 7);
  // No token counts: Usage opens with the runs, and no Tokens row.
  tokenUsage = false;
  seed();
  let router = usageRoutes("/settings/usage");
  await waitFor(() => expect(total()).toBe("120 runs"));
  expect(router.state.location.pathname).toBe("/settings/usage");
  expect(page().queryByRole("link", { name: /Tokens/ })).toBeNull();
  cleanup();
  // ...and the Tokens page's address goes to Settings.
  router = usageRoutes("/settings/usage/tokens");
  await waitFor(() => expect(router.state.location.pathname).toBe("/settings"));
  cleanup();

  // With them, both.
  queryClient.clear();
  tokenUsage = true;
  seed();
  router = usageRoutes("/settings/usage");
  await waitFor(() => expect(total()).toBe("120 runs"));
  expect(
    page()
      .getByRole("link", { name: /Tokens/ })
      .getAttribute("href"),
  ).toBe("/settings/usage/tokens");
  expect(router.state.location.pathname).toBe("/settings/usage");
});

test("Usage with the new design off: today's tokens page, and Settings where there are none", async () => {
  document.documentElement.removeAttribute("data-redesign");
  tokenUsage = false;
  seed();
  const router = usageRoutes("/settings/usage");
  await waitFor(() => expect(router.state.location.pathname).toBe("/settings"));
  expect(runUsageReads).toEqual([]);
});

test("Usage: an OpenBot that doesn't count runs yet says so, and still opens the tokens", async () => {
  seed();
  open(<RunUsagePage />);
  expect(await page().findByText("No run counts here yet")).toBeTruthy();
  expect(
    page()
      .getByRole("link", { name: /Tokens/ })
      .getAttribute("href"),
  ).toBe("/settings/usage/tokens");
});
