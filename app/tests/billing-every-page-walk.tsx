import { afterAll, afterEach, beforeAll, beforeEach, expect } from "bun:test";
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
} from "@testing-library/react";
import type { Billing, OrganizationPlan } from "@/lib/api/generated/model";
import { getGetPersonalAiConnectionResponseMock } from "@/lib/api/generated/models/models.msw";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { ListOrganizationsResponse } from "@/lib/api/generated/organizations/organizations.zod";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { forgetClosedBillingNotice } from "@/lib/licence/billing-notice";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { hideCardNeeded } from "@/lib/plan/card-needed";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import { settleReactWork } from "./settle-react-work";

/*
 * The app as it ships (its generated route tree, its real sign-in gate, frames and pages) against a
 * fake of OpenBot's API at the fetch boundary, for the billing tests. It answers who is signed in,
 * the plan, the billing state and whether the new design is drawn, and refuses everything else.
 *
 * And the walk over every page behind sign-in, the route tree's own list of them, so a route added
 * tomorrow is walked without anybody adding it here: on each, a failed payment's bar is there once,
 * and the page opens, or says why not. An old address in the screen guide (-screen-guide.json) sends
 * the visit on, and so do the pages named for the design walked (SENT_ON), each with what sends it.
 * Any other page that lands elsewhere fails by name. The walk once only asked that more than 70% of
 * pages open; the new design's pages, sent to their place in today's design, took it under that while
 * nothing was wrong, and a page that broke could hide in the other 30%.
 */

const NativeResponse = globalThis.Response;
export const ORG = "/api/v2/organizations/default";
const DAY = 24 * 60 * 60 * 1000;
export const at = (days: number) =>
  new Date(Date.now() + days * DAY).toISOString();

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
export type World = {
  /** A license of the company's own: true. OpenBot Desktop's own and an organization's plan: false. */
  licensed: boolean;
  role: "admin" | "member";
  email: string;
  /** The organization's plan, or the status the read fails with. */
  plan: OrganizationPlan | number;
  billing: Billing | number;
  /** Whether the server offers this person the new design. */
  redesign: boolean;
};
export let world: World;
export const asked: string[] = [];

export const plan = (
  over: Partial<OrganizationPlan> = {},
): OrganizationPlan => ({
  required: true,
  status: "active",
  trialEndsAt: null,
  renewsAt: null,
  addCardUrl: null,
  ...over,
});
export const billing = (over: Partial<Billing> = {}): Billing => ({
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
export const late = (over: Partial<Billing> = {}) =>
  billing({
    status: "payment_failed",
    since: at(-10),
    locksAt: at(4.5),
    daysUntilLock: 4,
    ...over,
  });
export const locked = (over: Partial<Billing> = {}) =>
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
        redesign: world.redesign,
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

/**
 * The fake server, a fresh world and a fresh page for every test of the file that calls this, in a
 * window of `width` (happy-dom's own 1024 where none is given).
 */
export function fakeServerForEveryTest(width?: number) {
  beforeAll(() =>
    GlobalRegistrator.register({
      url: "http://localhost/",
      ...(width ? { width, height: 900 } : {}),
    }),
  );
  beforeEach(() => {
    world = {
      licensed: false,
      role: "admin",
      email: "priya@northwind.example",
      plan: plan(),
      billing: billing(),
      redesign: false,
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
}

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

/** Sent on in both designs, by what the deployment doesn't offer here or what the fake has none of. */
const SENT_ON_IN_EITHER: Record<string, string> = {
  "/admin/identity-providers":
    "OpenBot Cloud signs in with CopilotKit, so no identity provider (the organization's plan only)",
  "/admin/instructions": "organization instructions are off",
  "/admin/usage": "token usage is off",
  "/settings/usage": "token usage is off",
  "/settings/usage/tokens": "token usage is off",
  "/settings/activity": "the personal edition's",
  "/settings/plugins/$": "the personal edition's",
  "/settings/vault/new": "the personal edition's",
  "/skills/new": "the personal edition's",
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

/**
 * The pages that aren't old addresses but send the visit on in the worlds walked here (the team
 * edition, no token usage or organization instructions, a fake that has no record of anything), by
 * design walked, each by what sends it. A page that should open and doesn't is a bug; one added that
 * only some worlds open is named here with why.
 */
export const SENT_ON: Record<"today" | "new", Record<string, string>> = {
  today: {
    ...SENT_ON_IN_EITHER,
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
  },
  new: {
    ...SENT_ON_IN_EITHER,
    // Today's pages the new design holds elsewhere, each sent to where it is now.
    ...each(
      ["/bots", "/bots/templates", "/bots/templates/x"],
      "the new design has no Bots page: Explore Bots or New Bot opens over Home (bots-address.tsx)",
    ),
    ...each(
      [
        "activity",
        "approvals",
        "apps",
        "computer",
        "connectors",
        "connectors/new",
        "instructions",
        "memory",
        "proactivity",
        "proactivity/events/new",
        "proactivity/focuses/new",
        "proactivity/learned",
        "proactivity/reports-to",
        "proactivity/schedule",
        "reach",
        "routines",
        "settings",
        "setup",
        "setup/key",
        "setup/x",
        "sharing",
        "skills",
      ].map((tab) => `/bots/x/${tab}`),
      "a Bot's page opens as that page of Bot settings, on the Bot (-bot-settings-address.ts)",
    ),
    ...each(
      [
        "activity",
        "connectors",
        "connectors/new",
        "routines",
        "sharing",
        "skills",
      ].map((tab) => `/bot-admin/x/${tab}`),
      "Bot Admin's tab opens as that page of Bot settings, on the Bot (-bot-settings-address.ts)",
    ),
    ...each(
      [
        "/routines",
        "/routines/check-ins/x",
        "/routines/goals/x",
        "/routines/new",
        "/routines/schedules/x",
        "/routines/schedules/x/edit",
      ],
      "Routines open in the side panel over Home (routines.tsx)",
    ),
    "/new-subthread":
      "main chats are off, so a conversation starts at /channel/new",
    "/settings/notifications/x": "no kind of update is called x",
    "/settings/organization/cancel-plan":
      "no saved card pays for the plan, so there is nothing to cancel here",
    "/settings/organization/invoices":
      "no saved card pays for the plan, so there are no invoices",
  },
};

function each(pages: string[], cause: string): Record<string, string> {
  return Object.fromEntries(pages.map((page) => [page, cause]));
}

const PAYMENT = { name: "Payment" } as const;

export function openApp(page = "/") {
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
export type App = ReturnType<typeof openApp>;

/** The state of the one bar there is, or how many there are. */
export const state = (app: App) => {
  const bars = app.bars();
  return bars.length === 1
    ? bars[0]?.getAttribute("data-billing-bar")
    : `${bars.length} bars`;
};
export const shows = (app: App, said: string) =>
  waitFor(() => expect(state(app)).toBe(said), { timeout: 5_000 });

const DIALOG = "[aria-modal=true], [role=dialog], [role=alertdialog]";

/**
 * Closes what a page opened over itself, as the person would with Escape, so the next page is read
 * as it opens and not through the last one's dialog: New Bot is the app's own, not the address's,
 * and stays open across pages.
 */
async function closeDialogs() {
  for (let tries = 0; tries < 3; tries += 1) {
    const open = document.querySelector(DIALOG);
    if (!open) return;
    await act(async () => {
      fireEvent.keyDown(open, { key: "Escape", code: "Escape" });
    });
    await settleReactWork();
  }
}

/**
 * The bar's state on a page the walk opened. An address the new design opens as a dialog over the
 * screen (New Bot at /bots/templates, Bot settings at a Bot's old tabs) makes the page behind it
 * inert, the bar with it, as a modal should: there the bar is read behind the dialog, one in the
 * page and none in the dialog.
 */
function walkState(app: App): string | null | undefined {
  const modal = document.querySelector(DIALOG);
  if (!modal) return state(app);
  const behind = [...document.querySelectorAll("[data-billing-bar]")].filter(
    (bar) => !modal.contains(bar),
  );
  return behind.length === 1
    ? behind[0]?.getAttribute("data-billing-bar")
    : `${behind.length} bars behind a dialog`;
}

/** The app has read everything it asks of the plan, and drawn what came of it. */
export async function settled(app: App) {
  await waitFor(() => expect(asked).toContain(`${ORG}/plan`), {
    timeout: 5_000,
  });
  await app.findAllByRole("main", {}, { timeout: 5_000 }).catch(() => []);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0), {
    timeout: 5_000,
  });
  await settleReactWork();
}

/** The billing worlds every page is walked in: the last days to pay, and locked. */
export const BILLING_WORLDS = [
  ["the last days to pay, on an organization's plan", false, "payment_failed"],
  ["locked, on a license of the company's own", true, "locked"],
] as const;

/**
 * Every page, in one design and one billing world: the bar is there once on each, and each opens,
 * or is an old address, or is named in SENT_ON for this design with what sends it on.
 */
export async function walkEveryPage(
  design: "today" | "new",
  licensed: boolean,
  said: "payment_failed" | "locked",
) {
  world.redesign = design === "new";
  world.licensed = licensed;
  if (licensed) world.plan = 404;
  world.billing = said === "locked" ? locked() : late();
  const sentOnHere = SENT_ON[design];
  const pages = pagesBehindSignIn();
  const app = openApp();
  await shows(app, said);
  const missing: string[] = [];
  const sentOn: string[] = [];
  const stuck: string[] = [];
  for (const { page, oldAddress } of pages) {
    /*
     * Each address is opened in place, as a bookmark, a link from an email or a reload opens it. A
     * push is a press inside the app, which the new design takes over for some addresses and opens
     * what they name over the screen instead (bots-address.tsx `BotsAddressesOpenHere`): that
     * navigation is stopped and never settles, and the walk waited on it for ever.
     *
     * The walk waits on what the visit says, that it is done, with no clock of its own
     * (scripts/real-clock-bounds.ts): a visit that never says so meets the wait's own limit and is
     * named, and the walk goes on.
     */
    let went = false;
    act(() => {
      void app.router
        .navigate({ to: page, replace: true } as never)
        .then(() => {
          went = true;
        });
    });
    await waitFor(() => expect(went).toBe(true), { timeout: 10_000 }).catch(
      () => stuck.push(page),
    );
    const landed = app.router.state.location.pathname;
    await waitFor(() => expect(walkState(app)).toBe(said), {
      timeout: 5_000,
    }).catch(() => missing.push(`${page} (at ${landed}): ${walkState(app)}`));
    await closeDialogs();
    // Opened, not sent elsewhere: every page but an old address and those named for this design.
    if (landed !== page && !oldAddress && !(page in sentOnHere))
      sentOn.push(`${page} -> ${landed}`);
  }
  expect(stuck).toEqual([]);
  expect(missing).toEqual([]);
  expect(sentOn).toEqual([]);
  // Every page named for this design is still a page, so the list names nothing that has gone.
  const walked = new Set(pages.map(({ page }) => page));
  expect(Object.keys(sentOnHere).filter((page) => !walked.has(page))).toEqual(
    [],
  );
}
