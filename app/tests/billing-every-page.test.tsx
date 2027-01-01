import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createMemoryHistory,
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
import type { Billing, OrganizationPlan } from "@/lib/api/generated/model";
import { getGetPersonalAiConnectionResponseMock } from "@/lib/api/generated/models/models.msw";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { ListOrganizationsResponse } from "@/lib/api/generated/organizations/organizations.zod";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { forgetClosedBillingNotice } from "@/lib/licence/billing-notice";
import { stopIfReadOnly } from "@/lib/licence/read-only";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { hideCardNeeded } from "@/lib/plan/card-needed";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import { settleReactWork } from "./settle-react-work";

/*
 * A FAILED PAYMENT IS SAID ON EVERY PAGE, AND A LOCKED PLAN STANDS IN FOR NONE OF THEM.
 *
 * The app as it ships (its generated route tree, its real sign-in gate, frames and pages) against a fake
 * of OpenBot's API at the fetch boundary. It answers who is signed in, the plan and the billing state,
 * and refuses everything else. Every page behind sign-in is visited, the route tree's own list of them,
 * so a route added tomorrow is walked without anybody adding it here.
 *
 * Each page opens, or says why not: an old address in the screen guide (-screen-guide.json) sends the
 * visit on, and so do the pages named in SENT_ON_HERE, in these worlds. The walk once only asked that
 * more than 70% of pages open; the new design's pages, sent to their place in today's design, took it
 * under that while nothing was wrong, and a page that broke could hide in the other 30%.
 */

const NativeResponse = globalThis.Response;
const ORG = "/api/v2/organizations/default";
const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();

const json = (body: unknown) => NativeResponse.json(body);
const refused = (status = 404) =>
  new NativeResponse(
    JSON.stringify({
      status,
      code: status === 404 ? "NOT_FOUND" : "INTERNAL",
      title: "Couldn't do that.",
      detail: "Couldn't do that.",
    }),
    { status, headers: { "content-type": "application/problem+json" } },
  );

/** Where OpenBot runs, who is looking, and what the server says of the plan. */
type World = {
  /** A license of the company's own: true. OpenBot Desktop's own and an organization's plan: false. */
  licensed: boolean;
  role: "admin" | "member";
  email: string;
  /** The organization's plan, or the status the read fails with. */
  plan: OrganizationPlan | number;
  billing: Billing | number;
};
let world: World;
const asked: string[] = [];

const plan = (over: Partial<OrganizationPlan> = {}): OrganizationPlan => ({
  required: true,
  status: "active",
  trialEndsAt: null,
  renewsAt: null,
  addCardUrl: null,
  ...over,
});
const billing = (over: Partial<Billing> = {}): Billing => ({
  status: "none",
  since: null,
  asOf: at(0),
  trialEndsAt: null,
  trialDaysLeft: null,
  locksAt: null,
  daysUntilLock: null,
  lockReason: null,
  canPay: true,
  billingUrl: "http://localhost/api/auth/hosted/billing",
  connected: true,
  noticeDue: false,
  cardExpiresOn: null,
  ...over,
});
const late = (over: Partial<Billing> = {}) =>
  billing({
    status: "payment_failed",
    since: at(-10),
    locksAt: at(4.5),
    daysUntilLock: 4,
    ...over,
  });
const locked = (over: Partial<Billing> = {}) =>
  billing({
    status: "locked",
    since: at(-1),
    lockReason: "payment_failed",
    ...over,
  });

function answer(path: string): Response {
  if (path === `${ORG}/billing`)
    return typeof world.billing === "number"
      ? refused(world.billing)
      : json(world.billing);
  if (path === `${ORG}/plan`)
    return typeof world.plan === "number"
      ? refused(world.plan)
      : json(world.plan);
  if (path === `${ORG}/deployment`)
    return json(
      GetDeploymentResponse.parse({
        ...getGetDeploymentResponseMock(),
        edition: "team",
        authProviders: ["google"],
        hostedSignIn: !world.licensed,
        licenceStatus: world.licensed,
        ssoConfigured: false,
        ssoRequired: false,
        botAdmin: true,
      }),
    );
  if (path === "/api/v2/people/me/organizations")
    return json(
      ListOrganizationsResponse.parse({
        organizations: [
          {
            id: "default",
            slug: "default",
            name: "Northwind Freight",
            role: world.role,
            active: true,
            personal: false,
          },
        ],
        canCreate: false,
        nextCursor: null,
      }),
    );
  if (path === `${ORG}/people/me`)
    return json({
      person: {
        id: "priya",
        email: world.email,
        name: "Priya Raman",
        needsName: false,
        image: null,
        role: world.role,
        onboarding: { step: 3, completedAt: "2026-11-01T09:00:00.000Z" },
      },
      openbotVersion: null,
    });
  if (path === `${ORG}/people/me/terms`)
    return json({ current: null, accepted: null, acceptanceNeeded: false });
  if (path === `${ORG}/people/me/ai-connection`)
    return json({
      ...getGetPersonalAiConnectionResponseMock(),
      required: false,
      uses: "personal",
    });
  if (path === `${ORG}/shortened-tool-names`) return json({ names: {} });
  return refused();
}

const originalFetch = globalThis.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => {
  world = {
    licensed: false,
    role: "admin",
    email: "priya@northwind.example",
    plan: plan(),
    billing: billing(),
  };
  asked.length = 0;
  queryClient.clear();
  forgetClosedBillingNotice();
  hideCardNeeded();
  setCurrentOrganization("default");
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const { pathname } = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      asked.push(pathname);
      return answer(pathname);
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
  await GlobalRegistrator.unregister();
});

/** The routes the screen guide calls old addresses, by the id each route file gives its route. */
function oldAddressIds(): Set<string> {
  const routes = join(import.meta.dir, "..", "src", "routes");
  const guide = JSON.parse(
    readFileSync(join(routes, "-screen-guide.json"), "utf8"),
  ) as { routes: Record<string, { oldAddress?: boolean }> };
  const ids = new Set<string>();
  for (const [file, entry] of Object.entries(guide.routes)) {
    if (entry.oldAddress !== true) continue;
    const id = /createFileRoute\(\s*["']([^"']+)["']/.exec(
      readFileSync(join(routes, file), "utf8"),
    )?.[1];
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * Every page behind sign-in, as the generated route tree lists them, at an address that opens it,
 * and whether the screen guide calls it an old address (one that only sends the visit on).
 */
function pagesBehindSignIn(): { page: string; oldAddress: boolean }[] {
  const router = createRouter({ routeTree, context: {} as never });
  const routes = Object.values(router.routesById) as AnyRoute[];
  const old = oldAddressIds();
  const leaves = routes.filter(
    (route) =>
      route.id.startsWith("/_authed/") &&
      // The catch-all for an address with no page (`_authed/_app/$.tsx`) is no page of its own.
      route.id !== "/_authed/_app/$" &&
      !routes.some((other) => other.parentRoute === route),
  );
  const byPage = new Map<string, boolean>();
  for (const route of leaves) {
    const page =
      route.fullPath.replace(/\$[A-Za-z]*\b/g, "x").replace(/\/$/, "") || "/";
    // An address two routes share is old only if both are.
    byPage.set(page, (byPage.get(page) ?? true) && old.has(route.id));
  }
  return [...byPage]
    .map(([page, oldAddress]) => ({ page, oldAddress }))
    .sort((a, b) => a.page.localeCompare(b.page));
}

/**
 * The pages that aren't old addresses but send the visit on in the worlds walked here (today's
 * design, the team edition, no token usage or organization instructions, a fake that has no record
 * of anything), each by what sends it. Any other page that lands elsewhere fails, by name: a page
 * that should open and doesn't is a bug, and one added that only some worlds open is listed here
 * with why.
 */
const SENT_ON_HERE: Record<string, string> = {
  // Pages only the new design has, sent to their place in today's.
  "/admin/spend": "new design only",
  "/admin/spend/x": "new design only",
  "/inbox": "new design only",
  "/inbox/findings/x": "new design only",
  "/new-subthread": "new design only",
  "/settings/account-access": "new design only",
  "/settings/billing": "new design only",
  "/settings/billing/estimate": "new design only",
  "/settings/every-bot": "new design only",
  "/settings/notifications/brief": "new design only",
  "/settings/notifications/checks": "new design only",
  "/settings/notifications/checks/activity": "new design only",
  "/settings/notifications/checks/bots": "new design only",
  "/settings/notifications/checks/connections": "new design only",
  "/settings/notifications/checks/frequency": "new design only",
  "/settings/notifications/checks/instructions": "new design only",
  "/settings/notifications/x": "new design only",
  "/settings/organization/cancel-plan": "new design only",
  "/settings/organization/invite": "new design only",
  "/settings/organization/invoices": "new design only",
  "/settings/organization/members/x": "new design only",
  "/settings/organizations": "new design only",
  "/settings/usage/tokens": "new design only, and token usage is off",
  // What the deployment doesn't offer here.
  "/admin/identity-providers":
    "OpenBot Cloud signs in with CopilotKit, so no identity provider (the organization's plan only)",
  "/admin/instructions": "organization instructions are off",
  "/admin/usage": "token usage is off",
  "/settings/usage": "token usage is off",
  "/settings/activity": "the personal edition's",
  "/settings/plugins/$": "the personal edition's",
  "/settings/vault/new": "the personal edition's",
  "/skills/new": "the personal edition's",
  // A record, or a moment, the fake has none of.
  "/admin/artifacts/turn-off/x": "no such setting",
  "/admin/computers/x/x": "no such change",
  "/admin/history-sync/x": "no such source",
  "/reconnect": "nothing to reconnect",
  "/reconnect/x": "nothing to reconnect",
  "/s/x": "no skin has this screen",
  "/start/x": "no conversation being started",
  "/onboarding": "setup is done",
  "/terms": "the terms are agreed",
};

const PAYMENT = { name: "Payment" } as const;

function openApp(page = "/") {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [page] }),
    context: { queryClient },
    defaultErrorComponent: ReportedErrorComponent,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const bars = () => view.queryAllByRole("complementary", PAYMENT);
  return { ...view, router, bars };
}
type App = ReturnType<typeof openApp>;

/** The state of the one bar there is, or how many there are. */
const state = (app: App) => {
  const bars = app.bars();
  return bars.length === 1
    ? bars[0]?.getAttribute("data-billing-bar")
    : `${bars.length} bars`;
};
const shows = (app: App, said: string) =>
  waitFor(() => expect(state(app)).toBe(said), { timeout: 5_000 });

/** The app has read everything it asks of the plan, and drawn what came of it. */
async function settled(app: App) {
  await waitFor(() => expect(asked).toContain(`${ORG}/plan`), {
    timeout: 5_000,
  });
  await app.findAllByRole("main", {}, { timeout: 5_000 }).catch(() => []);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0), {
    timeout: 5_000,
  });
  await settleReactWork();
}

describe("every page", () => {
  test.each([
    [
      "the last days to pay, on an organization's plan",
      false,
      "payment_failed",
    ],
    ["locked, on a license of the company's own", true, "locked"],
  ] as const)(
    "%s: the bar is there once, and the page asked for opens",
    async (_what, licensed, said) => {
      world.licensed = licensed;
      if (licensed) world.plan = 404;
      world.billing = said === "locked" ? locked() : late();
      const pages = pagesBehindSignIn();
      const app = openApp();
      await shows(app, said);
      const missing: string[] = [];
      const sentOn: string[] = [];
      for (const { page, oldAddress } of pages) {
        await act(() => app.router.navigate({ to: page } as never));
        const landed = app.router.state.location.pathname;
        await shows(app, said).catch(() =>
          missing.push(`${page} (at ${landed}): ${state(app)}`),
        );
        // Opened, not sent elsewhere: every page but an old address and those named above.
        if (landed !== page && !oldAddress && !(page in SENT_ON_HERE))
          sentOn.push(`${page} -> ${landed}`);
      }
      expect(missing).toEqual([]);
      expect(sentOn).toEqual([]);
      // Every page named above is still a page, so the list names nothing that has gone.
      const walked = new Set(pages.map(({ page }) => page));
      expect(
        Object.keys(SENT_ON_HERE).filter((page) => !walked.has(page)),
      ).toEqual([]);
    },
    600_000,
  );
});

describe("who is stopped", () => {
  test.each([
    ["an organization's plan", false, "admin"],
    ["an organization's plan", false, "member"],
    ["a license of the company's own", true, "admin"],
    ["a license of the company's own", true, "member"],
  ] as const)(
    "locked, on %s (licensed: %p), read by %s: nothing can be sent, and it goes on by itself once it is paid",
    async (_what, licensed, role) => {
      const pays = role === "admin";
      const seen = pays ? {} : { canPay: false, billingUrl: null };
      Object.assign(world, {
        licensed,
        role,
        plan: licensed ? 404 : plan({ status: "past_due" }),
        billing: locked(seen),
      });
      const app = openApp();
      await shows(app, "locked");
      // The message box's place says why, and an admin has the way to pay in it as well.
      const note = await app.findByRole("note", {}, { timeout: 5_000 });
      expect(app.queryByRole("textbox")).toBeNull();
      expect(within(note).queryAllByRole("link")).toHaveLength(pays ? 1 : 0);
      expect(
        within(app.bars()[0] as HTMLElement).queryAllByRole("link"),
      ).toHaveLength(pays ? 1 : 0);
      // One word on it: the plan's own bar says nothing beside it.
      expect(app.queryByRole("complementary", { name: "Plan" })).toBeNull();
      act(() => void expect(stopIfNeedsCard()).toBeTrue());
      await app.findByRole("dialog");
      fireEvent.click(
        app.getByRole("button", { name: pays ? "Not now" : "Got it" }),
      );
      await waitFor(() => expect(app.queryByRole("dialog")).toBeNull());

      // Paid, by whoever paid: nobody loads the page again.
      world.billing = billing({
        ...seen,
        status: licensed ? "paid" : "none",
        asOf: at(0.01),
      });
      if (!licensed) world.plan = plan();
      fireEvent(window, new Event("focus"));
      await waitFor(() => expect(app.bars()).toHaveLength(0), {
        timeout: 5_000,
      });
      await app.findByRole("textbox", {}, { timeout: 5_000 });
      expect(app.queryByRole("note")).toBeNull();
      expect(stopIfNeedsCard()).toBeFalse();
    },
    30_000,
  );

  test("what somebody has typed when it locks is there again once it is paid", async () => {
    const app = openApp();
    const box = await app.findByRole("textbox", {}, { timeout: 5_000 });
    await settled(app);
    box.focus();
    await act(async () => {
      document.execCommand?.("insertText", false, "Draft the Q3 note");
      if (!box.textContent) box.textContent = "Draft the Q3 note";
      fireEvent.input(box);
    });
    world.billing = locked();
    await act(() =>
      queryClient.invalidateQueries({ queryKey: ["licence", "billing"] }),
    );
    await shows(app, "locked");
    expect(app.queryByRole("textbox")).toBeNull();
    world.billing = billing({ asOf: at(0.01) });
    fireEvent(window, new Event("focus"));
    const again = await app.findByRole("textbox", {}, { timeout: 5_000 });
    expect(again.textContent).toContain("Draft the Q3 note");
  }, 30_000);

  test.each([
    ["the plan alone says the payment failed", late(), "past_due"],
    [
      "there is no day from the server",
      late({
        daysUntilLock: null,
        locksAt: null,
        since: null,
        noticeDue: true,
      }),
      "past_due",
    ],
    ["the plan hasn't heard yet", late(), "active"],
  ] as const)(
    "in the days there are to pay everything runs, with the warning and no other: %s",
    async (_what, answers, status) => {
      world.billing = answers;
      world.plan = plan({ status, addCardUrl: "/api/auth/hosted/checkout" });
      const app = openApp();
      await shows(app, "payment_failed");
      await app.findByRole("textbox", {}, { timeout: 5_000 });
      expect(app.queryByRole("complementary", { name: "Plan" })).toBeNull();
      expect(app.queryByRole("dialog")).toBeNull();
      expect(stopIfNeedsCard()).toBeFalse();
      expect(stopIfReadOnly()).toBeFalse();
    },
    30_000,
  );

  // Our own people are billed and stopped as everybody is.
  test("somebody of CopilotKit's own is told and stopped like everybody", async () => {
    world.email = "priya@copilotkit.ai";
    world.billing = locked();
    const app = openApp();
    await shows(app, "locked");
    expect(stopIfReadOnly()).toBeTrue();
  }, 30_000);
});

describe("nobody is warned or stopped", () => {
  const FREE = plan({ status: "free", freeRunsUsedPercent: 10 });
  test.each([
    [
      "a license we cut for a year or for a network with no way out",
      { licensed: true, plan: 404, billing: billing({ billingUrl: null }) },
      true,
    ],
    [
      "a trial from before the plan, which can be paid for",
      { licensed: true, plan: 404, billing: billing() },
      true,
    ],
    [
      "OpenBot Desktop's own",
      { licensed: false, plan: 404, billing: locked() },
      false,
    ],
    [
      "an organization that never had a plan, on its free runs",
      { licensed: false, plan: FREE, billing: billing() },
      true,
    ],
    [
      "a state this app doesn't know",
      {
        licensed: false,
        plan: plan(),
        billing: billing({ status: "on_hold" }),
      },
      true,
    ],
    [
      "a billing read that fails",
      { licensed: false, plan: plan({ status: "past_due" }), billing: 500 },
      true,
    ],
    [
      "a billing read that fails on a license",
      { licensed: true, plan: 404, billing: 500 },
      true,
    ],
    ["both reads failing", { licensed: false, plan: 500, billing: 500 }, false],
  ] as const)(
    "%s",
    async (_what, given, asks) => {
      Object.assign(world, given);
      const app = openApp();
      await app.findByRole("textbox", {}, { timeout: 10_000 });
      await settled(app);
      if (asks) await waitFor(() => expect(asked).toContain(`${ORG}/billing`));
      else expect(asked).not.toContain(`${ORG}/billing`);
      await settled(app);
      expect(app.bars()).toHaveLength(0);
      expect(app.queryByRole("textbox")).not.toBeNull();
      expect(stopIfNeedsCard()).toBeFalse();
      expect(stopIfReadOnly()).toBeFalse();
    },
    30_000,
  );

  test("the last good answer stays when a later read fails: locked stays locked, and running stays running", async () => {
    world.billing = locked();
    const app = openApp();
    await shows(app, "locked");
    const reads = () => asked.filter((path) => path === `${ORG}/billing`);
    const before = reads().length;
    world.billing = 500;
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(reads().length).toBeGreaterThan(before));
    await settled(app);
    expect(state(app)).toBe("locked");
  }, 30_000);
});
