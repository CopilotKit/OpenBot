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
} from "@testing-library/react";
import { OrganizationSettingsPage } from "@/components/organizations/organization-settings-page";
import { CancelPlanPage } from "@/components/plan/cancel-plan-page";
import { PlanInvoicesPage } from "@/components/plan/invoices-page";
import type { Billing, OrganizationPlan } from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { seatCost } from "@/lib/plan/words";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * An owner or an admin ends OpenBot Cloud's plan and reads its invoices: from the Organization page
 * to the screen that says when it ends, back to a page that offers to keep it, and kept. The app's
 * own screens and its one query client, against a server that answers at the API's addresses and
 * remembers what was asked of it, as the real one does.
 */

const ORG = "org_ana";
const PLAN = `/api/v2/organizations/${ORG}/plan`;
const PAID_UNTIL = "2099-01-28T12:00:00.000Z";
const YEAR = /2099/;

let plan: OrganizationPlan;
/** While set, the server refuses to cancel or keep, with this. */
let refusal: string | null = null;
/** While set, reading the plan waits for it. */
let reading: Promise<void> | null = null;
/** Where the organization stands on its payments, once one has failed. */
let billing: Billing | null = null;
const asked: string[] = [];
const originalFetch = global.fetch;
let wasServer = true;

/** Latest first, the last with a status a later server might send and this app has never heard of. */
const INVOICES = (
  [
    [12, 123456, "unpaid"],
    [11, 1088, "partially_refunded", 250],
    [10, 1632, "refunded", 1632],
    ["09", 1000, "paid"],
    ["08", 544, "written_off_by_hand"],
  ] as const
).map(([month, totalCents, status, refundedCents]) => ({
  id: `in_${month}`,
  issuedAt: `2026-${month}-28T12:00:00.000Z`,
  totalCents,
  status,
  ...(refundedCents ? { refundedCents } : {}),
  url: `https://invoice.example/in_${month}`,
}));

const running = (): OrganizationPlan => ({
  required: true,
  status: "active",
  trialEndsAt: null,
  renewsAt: PAID_UNTIL,
  addCardUrl: null,
  cardOnFile: true,
  billingUrl: `/api/auth/hosted/billing?organizationId=${ORG}`,
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  wasServer = environmentManager.isServer();
  environmentManager.setIsServer(() => false);
});
afterAll(async () => {
  await settleReactWork();
  setCurrentOrganization(undefined);
  environmentManager.setIsServer(() => wasServer);
  GlobalRegistrator.unregister();
});

beforeEach(() => {
  queryClient.clear();
  asked.length = 0;
  refusal = null;
  reading = null;
  billing = null;
  plan = running();
  setCurrentOrganization(ORG);
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://openbot.invalid/");
      const method = init?.method ?? "GET";
      asked.push(`${method} ${url.pathname}`);
      if (url.pathname === PLAN) {
        await reading;
        return Response.json(plan);
      }
      if (url.pathname === `/api/v2/organizations/${ORG}/billing` && billing)
        return Response.json(billing);
      if (url.pathname === `${PLAN}/invoices`) {
        // Two to a page: the cursor is the last one shown.
        const from =
          INVOICES.findIndex(
            (one) => one.id === url.searchParams.get("cursor"),
          ) + 1;
        const invoices = INVOICES.slice(from, from + 2);
        return Response.json({
          invoices,
          nextCursor: from + 2 < INVOICES.length ? invoices.at(-1)?.id : null,
        });
      }
      if (method === "POST") {
        expect(new Headers(init?.headers).get("Idempotency-Key")).toBeTruthy();
        if (refusal)
          return Response.json(
            { status: 409, title: "Conflict", detail: refusal },
            {
              status: 409,
              headers: { "content-type": "application/problem+json" },
            },
          );
        const { endsAt: _ended, ...kept } = running();
        plan = url.pathname.endsWith("/cancel")
          ? { ...kept, renewsAt: null, endsAt: PAID_UNTIL }
          : kept;
        return Response.json(plan);
      }
      return Response.json({ members: [], invitations: [], nextCursor: null });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  global.fetch = originalFetch;
});

/**
 * The app at `path`, as somebody with this role in the organization, in today's design or, with
 * `redesign`, the new one (the server's answer, as `useRedesignAnswer` reads it).
 */
function openAt(path: string, role = "owner", redesign = false) {
  queryClient.setQueryDefaults(deploymentKeys.redesign(ORG), {
    staleTime: Number.POSITIVE_INFINITY,
  });
  queryClient.setQueryData(deploymentKeys.redesign(ORG), redesign);
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "ana",
    email: "ana@example.com",
    name: "Ana Lopez",
    role,
  });
  queryClient.setQueryData(organizationKeys.mine(), {
    organizations: [
      {
        id: ORG,
        slug: "acme",
        name: "Acme",
        role,
        active: true,
        personal: false,
      },
    ],
    canCreate: true,
    currentId: ORG,
  });
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: root.addChildren(
      (
        [
          ["/settings/organization", OrganizationSettingsPage],
          // Billing, where the new design keeps the plan's screens: only where they lead matters here.
          ["/settings/billing", () => <h1>Billing</h1>],
          ["/settings/organization/cancel-plan", CancelPlanPage],
          ["/settings/organization/invoices", PlanInvoicesPage],
        ] as const
      ).map(([address, component]) =>
        createRoute({ getParentRoute: () => root, path: address, component }),
      ),
    ),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { ...view, at: () => router.state.location.pathname };
}

const press = (control: HTMLElement) =>
  act(async () => {
    fireEvent.click(control);
  });
const writes = () => asked.filter((one) => one.startsWith("POST"));

test("an owner cancels the plan after being told when it ends, then keeps it", async () => {
  const view = openAt("/settings/organization");
  await press(await view.findByRole("link", { name: /^Cancel plan/ }));
  // Said before it is done: the day, and that nothing is lost. Nothing has been asked of the server.
  await view.findByRole("button", { name: "Cancel plan" });
  const said = view.getByRole("list").textContent ?? "";
  expect(said).toMatch(YEAR);
  expect(said).toContain("Nothing is deleted");
  await press(view.getByRole("link", { name: "Keep plan" }));
  await press(await view.findByRole("link", { name: /^Cancel plan/ }));
  expect(writes()).toEqual([]);

  await press(await view.findByRole("button", { name: "Cancel plan" }));
  const keep = await view.findByRole("button", { name: "Keep plan" });
  expect(view.at()).toBe("/settings/organization");
  expect(writes()).toEqual([`POST ${PLAN}/cancel`]);
  expect(view.container.textContent).toMatch(/Active until .*2099/);
  expect(view.queryByRole("link", { name: /^Cancel plan/ })).toBeNull();

  await press(keep);
  await view.findByRole("link", { name: /^Cancel plan/ });
  expect(writes()).toEqual([`POST ${PLAN}/cancel`, `POST ${PLAN}/keep`]);
  expect(view.queryByRole("button", { name: "Keep plan" })).toBeNull();
});

/*
 * Billing by a saved card is switched on for an organization by the server, with no new app. Until it is, the
 * two addresses lead back to the Organization page, which names neither.
 */
test("where no saved card pays, neither screen is there, and both are once the server says one does", async () => {
  const { cardOnFile: _card, billingUrl: _page, ...seatsFirst } = running();
  const noPlan: OrganizationPlan = {
    ...seatsFirst,
    required: false,
    status: "not_required",
    renewsAt: null,
  };
  for (const path of ["cancel-plan", "invoices"])
    for (const off of [seatsFirst, noPlan]) {
      queryClient.clear();
      plan = off;
      const view = openAt(`/settings/organization/${path}`);
      await waitFor(() => expect(view.at()).toBe("/settings/organization"));
      expect(view.container.textContent).not.toMatch(/invoice|cancel/i);
      expect(asked).not.toContain(`GET ${PLAN}/invoices`);
      // Switched on: the plan is read again, and nothing else changed.
      plan = running();
      await act(async () => {
        await queryClient.invalidateQueries();
      });
      await view.findByRole("link", { name: /^Invoices/ });
      await view.findByRole("link", { name: /^Cancel plan/ });
      cleanup();
    }
});

/*
 * FOUND IN THE STAGING WALK OF THE NEW DESIGN: Cancel plan, opened from a link or a reload on an
 * organization with no plan, sent the person to the Organization page (Organization lit, Back to
 * Settings). The new design keeps every one of Billing's screens under Billing, as its design has
 * them: each stays on its own address, says there is nothing there, goes back to Billing, and
 * reads no invoices. One rule for them all (`leavesWithNoCard`, `planHome`).
 */
test("in the new design, where no saved card pays, each plan screen stays on its address under Billing", async () => {
  const { cardOnFile: _card, billingUrl: _page, ...seatsFirst } = running();
  const noPlan: OrganizationPlan = {
    ...seatsFirst,
    required: false,
    status: "not_required",
    renewsAt: null,
  };
  for (const [path, nothing] of [
    ["cancel-plan", "There's no plan to cancel here"],
    ["invoices", "No invoices yet"],
  ] as const)
    for (const off of [seatsFirst, noPlan]) {
      queryClient.clear();
      plan = off;
      const view = openAt(`/settings/organization/${path}`, "owner", true);
      await view.findByText(nothing);
      expect(view.at()).toBe(`/settings/organization/${path}`);
      // Back, by where it goes: Billing, never the Organization page.
      const leads = [...view.container.querySelectorAll("a[href]")].map((a) =>
        a.getAttribute("href"),
      );
      expect(leads).toContain("/settings/billing");
      expect(leads).not.toContain("/settings/organization");
      cleanup();
    }
  expect(asked).not.toContain(`GET ${PLAN}/invoices`);
  expect(writes()).toEqual([]);
});

test("in the new design, keeping the plan and canceling it both go back to Billing", async () => {
  const kept = openAt("/settings/organization/cancel-plan", "owner", true);
  await press(await kept.findByRole("link", { name: "Keep plan" }));
  await waitFor(() => expect(kept.at()).toBe("/settings/billing"));
  expect(writes()).toEqual([]);
  cleanup();

  queryClient.clear();
  const canceled = openAt("/settings/organization/cancel-plan", "owner", true);
  await press(await canceled.findByRole("button", { name: "Cancel plan" }));
  await waitFor(() => expect(canceled.at()).toBe("/settings/billing"));
  expect(writes()).toEqual([`POST ${PLAN}/cancel`]);
});

test("canceling after a failed payment says the day Bots stop anyway, though the warning may be closed", async () => {
  plan = { ...running(), status: "past_due", renewsAt: null };
  billing = {
    status: "payment_failed",
    since: "2099-01-01T12:00:00.000Z",
    asOf: null,
    trialEndsAt: null,
    trialDaysLeft: null,
    locksAt: "2099-01-15T12:00:00.000Z",
    daysUntilLock: 9,
    lockReason: null,
    canPay: true,
    billingUrl: null,
    cardExpiresOn: null,
    connected: true,
    // Closed: no warning on the page to read the day from.
    noticeDue: false,
  };
  const view = openAt("/settings/organization/cancel-plan");
  await view.findByText(/Bots stop on January 15, 2099/);
  const said = view.getByRole("list").textContent ?? "";
  expect(said).toContain("canceling gives no extra time");
  expect(said).toContain("read-only");
  expect(said).not.toContain("everyone's Bots keep running until then");
  // Read-only is for everyone, so nobody is promised their free runs.
  expect(said).not.toContain("free Bot runs");
});

test("a cancel or a keep the server refuses says why, and the person stays where they were", async () => {
  refusal = "This organization has no plan running.";
  const cancel = openAt("/settings/organization/cancel-plan");
  await press(await cancel.findByRole("button", { name: "Cancel plan" }));
  expect((await cancel.findByRole("alert")).textContent).toContain(refusal);
  expect(cancel.at()).toBe("/settings/organization/cancel-plan");
  cleanup();

  queryClient.clear();
  plan = { ...running(), renewsAt: null, endsAt: PAID_UNTIL };
  const keep = openAt("/settings/organization");
  await press(await keep.findByRole("button", { name: "Keep plan" }));
  expect((await keep.findByRole("alert")).textContent).toContain(refusal);
});

test("a plan that ended while the page was open shows what is so now, never an error", async () => {
  const ended: OrganizationPlan = {
    ...running(),
    status: "none",
    renewsAt: null,
    addCardUrl: `/api/auth/hosted/checkout?organizationId=${ORG}`,
  };
  for (const [path, before, button, after] of [
    [
      "/settings/organization/cancel-plan",
      running(),
      "Cancel plan",
      "There's no plan to cancel here",
    ],
    [
      "/settings/organization",
      { ...running(), renewsAt: null, endsAt: PAID_UNTIL },
      "Keep plan",
      /Add a card/,
    ],
  ] as const) {
    queryClient.clear();
    reading = null;
    plan = before;
    const view = openAt(path);
    const control = await view.findByRole("button", { name: button });
    // It ends. The server refuses the press, and the plan is slow to be read again.
    plan = ended;
    refusal = "This organization has no plan running.";
    let read = () => {};
    reading = new Promise((resolve) => {
      read = resolve;
    });
    const readsBefore = asked.filter((one) => one === `GET ${PLAN}`).length;
    await press(control);
    await waitFor(() =>
      expect(
        asked.filter((one) => one === `GET ${PLAN}`).length,
      ).toBeGreaterThan(readsBefore),
    );
    expect(view.queryByRole("alert"), path).toBeNull();
    await act(async () => read());
    await view.findAllByText(after);
    expect(view.queryByRole("alert"), path).toBeNull();
    expect(view.queryByRole("button", { name: button }), path).toBeNull();
    cleanup();
  }
});

test("invoices come latest first, each says where it stands and opens in a new tab, and older ones follow", async () => {
  const view = openAt("/settings/organization");
  await press(await view.findByRole("link", { name: /^Invoices/ }));
  await view.findByText("$1,234.56");
  await press(view.getByRole("button", { name: "Show more" }));
  await view.findByText("$10.00");
  await press(view.getByRole("button", { name: "Show more" }));
  await view.findByText("$5.44");
  const links = view
    .getAllByRole("link")
    .filter((link) => link.getAttribute("target") === "_blank");
  expect(links.map((link) => link.getAttribute("href"))).toEqual(
    INVOICES.map((one) => one.url),
  );
  // A refunded one never reads as paid, and the last keeps its row without a status.
  expect(
    links.map((link) => (link.textContent ?? "").replace(/^.*2026/, "")),
  ).toEqual([
    "Not paid yet$1,234.56",
    "Partial refund of $2.50$10.88",
    "Refunded$16.32",
    "Paid$10.00",
    "$5.44",
  ]);
  expect(view.queryByRole("button", { name: "Show more" })).toBeNull();
});

test("a member, and an organization that pays another way, are offered neither and ask for neither", async () => {
  const {
    billingUrl: _none,
    cardOnFile: _saved,
    ...paysAnotherWay
  } = running();
  for (const [role, answer] of [
    ["member", { ...running(), billingUrl: null }],
    ["owner", paysAnotherWay],
  ] as const) {
    plan = answer;
    for (const path of [
      "/settings/organization",
      "/settings/organization/cancel-plan",
      "/settings/organization/invoices",
    ]) {
      queryClient.clear();
      const view = openAt(path, role);
      await view.findByText(
        // Paid for another way, neither screen is there: its address leads back to the page.
        role === "owner" || path.endsWith("organization")
          ? "Pricing"
          : /An owner or an admin/,
      );
      expect(view.queryByRole("link", { name: /^Invoices/ }), path).toBeNull();
      expect(
        view.queryByRole("link", { name: /^Cancel plan/ }),
        path,
      ).toBeNull();
      expect(view.queryByRole("button", { name: /plan$/ }), path).toBeNull();
      cleanup();
    }
  }
  expect(asked.filter((one) => one.includes("/invoices"))).toEqual([]);
  expect(writes()).toEqual([]);
});

test("inviting somebody while the plan is ending says the seat lasts until it does", () => {
  const said = seatCost(
    { ...running(), renewsAt: null, endsAt: PAID_UNTIL },
    { seats: 7, monthlyCents: 7150, nextSeatCents: 1300 },
  );
  expect(said).toMatch(YEAR);
  expect(said).toContain("last invoice");
  expect(said).toContain("$13 a month, before tax");
});
