import { afterAll, afterEach, beforeAll, beforeEach, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, waitFor } from "@testing-library/react";
import type { Billing, OrganizationPlan } from "@/lib/api/generated/model";
import { getGetPersonalAiConnectionResponseMock } from "@/lib/api/generated/models/models.msw";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { ListOrganizationsResponse } from "@/lib/api/generated/organizations/organizations.zod";
import { forgetClosedBillingNotice } from "@/lib/licence/billing-notice";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { hideCardNeeded } from "@/lib/plan/card-needed";
import { queryClient } from "@/query-client";
import {
  type Bar,
  type Design,
  openApp as openAnyApp,
  TEAM_ON_CLOUD,
  walkEveryPage,
} from "./every-page-walk";
import { settleReactWork } from "./settle-react-work";

/*
 * The app as it ships (its generated route tree, its real sign-in gate, frames and pages) against a
 * fake of OpenBot's API at the fetch boundary, for the billing tests. It answers who is signed in,
 * the plan, the billing state and whether the new design is drawn, and refuses everything else.
 *
 * And the walk over every page behind sign-in in one billing world (every-page-walk.tsx): on each, a
 * failed payment's bar is there once, and the page opens, or says why not.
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

const PAYMENT: Bar = {
  name: "Payment",
  says: (bar) => bar.getAttribute("data-billing-bar"),
};

export function openApp(page = "/") {
  const app = openAnyApp(page);
  const bars = () => app.queryAllByRole("complementary", PAYMENT);
  return { ...app, bars };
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
 * or is an old address, or is named for this design with what sends it on (every-page-walk.tsx).
 */
export async function walkEveryBillingPage(
  design: Design,
  licensed: boolean,
  said: "payment_failed" | "locked",
) {
  world.redesign = design === "new";
  world.licensed = licensed;
  if (licensed) world.plan = 404;
  world.billing = said === "locked" ? locked() : late();
  const app = openApp();
  await shows(app, said);
  await walkEveryPage({
    app,
    design,
    bar: PAYMENT,
    said,
    worldSendsOn: TEAM_ON_CLOUD[design],
  });
}
