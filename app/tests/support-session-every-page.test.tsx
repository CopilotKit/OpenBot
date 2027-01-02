import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, waitFor } from "@testing-library/react";
import { getGetPersonalAiConnectionResponseMock } from "@/lib/api/generated/models/models.msw";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import {
  type Bar,
  barSays,
  DESIGNS,
  DESKTOP_WIDTH,
  type Design,
  openApp,
  pagesBehindSignIn,
  TEAM_ON_CLOUD,
  walkEveryPage,
} from "./every-page-walk";
import { OrganizationsServed } from "./organizations-served";
import { settleReactWork } from "./settle-react-work";

// The walk reads the route files, a directory tree, to name the pages it visits.
setDefaultTimeout(15_000);

/*
 * A SUPPORT SESSION'S BAR IS ON EVERY PAGE IT CAN REACH, IN EITHER DESIGN.
 *
 * The app as it ships (its generated route tree, its real sign-in gate, frames and pages), opened in
 * a tab the server's support entry marked, against a fake of OpenBot's API at the fetch boundary that
 * answers who is signed in, the gates, the support session and which design is drawn, and refuses
 * everything else. Every page behind sign-in is visited (every-page-walk.tsx), the route tree's own
 * list of them, so a route added tomorrow is walked without anybody adding it here. On each, the bar
 * is there exactly once, found by its role and name: drawn by the page's frame where it has one, and
 * over the page where it hasn't (`SupportSessionLayer`), its error page included, as a page whose
 * reads were all refused shows. And each page opens, or says why not.
 */

const NativeResponse = globalThis.Response;
const ORG = "/api/v2/organizations/default";

const SESSION = {
  organizationId: "default",
  organizationName: "Northwind Freight",
  staffName: "Priya Raman",
  staffEmail: "priya@copilotkit.ai",
  enteredAt: new Date(Date.now() - 3_600_000).toISOString(),
  expiresAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
};

const json = (body: unknown) => NativeResponse.json(body);
const refused = () =>
  new NativeResponse(
    JSON.stringify({
      status: 404,
      code: "NOT_FOUND",
      title: "Couldn't find that.",
      detail: "Couldn't find that.",
    }),
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );

/** The pages the gate shows in place of the app: terms to agree to, onboarding unfinished. */
const gates = { terms: false, onboarding: false };
/** The design the server offers. */
let design: Design = "today";

/** The person's organizations, as the server lists them (organizations-served.ts). */
const ORGANIZATIONS = new OrganizationsServed(() => [
  {
    id: "default",
    slug: "default",
    name: "Northwind Freight",
    role: "admin",
    personal: false,
  },
]);

function answer(path: string): Response {
  const listed = ORGANIZATIONS.answer(path);
  if (path === `${ORG}/support-session`) return json(SESSION);
  if (path === `${ORG}/deployment`)
    return json(
      GetDeploymentResponse.parse({
        ...getGetDeploymentResponseMock(),
        edition: "team",
        authProviders: ["google"],
        hostedSignIn: true,
        ssoConfigured: false,
        ssoRequired: false,
        // Support sessions come with Bot admin (an organization offered it is the only one support
        // can enter), so its pages are walked as well, open, rather than sent elsewhere.
        botAdmin: true,
        redesign: design === "new",
      }),
    );
  if (listed) return json(listed);
  if (path === `${ORG}/people/me`)
    return json({
      person: {
        id: "priya",
        email: SESSION.staffEmail,
        name: SESSION.staffName,
        needsName: false,
        image: null,
        role: "admin",
        onboarding: {
          step: 3,
          completedAt: gates.onboarding ? null : "2026-11-01T09:00:00.000Z",
        },
      },
      openbotVersion: null,
    });
  if (path === `${ORG}/people/me/terms`)
    return json({
      current: null,
      accepted: null,
      acceptanceNeeded: gates.terms,
    });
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
const originalWebSocket = globalThis.WebSocket;

// At the new design's desktop width, where its side panel sits beside the page (every-page-walk.tsx).
beforeAll(() =>
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: DESKTOP_WIDTH,
    height: 900,
  }),
);
beforeEach(() => {
  gates.terms = false;
  gates.onboarding = false;
  design = "today";
  queryClient.clear();
  setCurrentOrganization("default");
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) =>
      answer(
        new URL(
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url,
          "http://localhost",
        ).pathname,
      ),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

test("the route tree lists the pages a support session reaches, the frames' and the rest", () => {
  const pages = pagesBehindSignIn().map(({ page }) => page);
  // Under the app's frame, Admin's and Settings', and pages drawn without one.
  for (const page of ["/", "/admin/support-access", "/onboarding", "/terms"])
    expect(pages).toContain(page);
  expect(pages.some((page) => page.startsWith("/settings/"))).toBeTrue();
});

const SUPPORT: Bar = { name: "Support session" };

/** The app, in a tab the server's support entry marked, open at `page` with the bar shown. */
async function openInSupportSession(page = "/") {
  // The server's entry marked this tab: it asks for its support session from here on.
  window.sessionStorage.setItem("openbot.support-session", "entered");
  const app = openApp(page);
  await waitFor(() => expect(barSays(SUPPORT)).toBe("shown"), {
    timeout: 5_000,
  });
  return app;
}

describe.each(DESIGNS)("in %s", (_name, walked) => {
  test("every page behind sign-in shows the support session's bar, once, and opens", async () => {
    design = walked;
    await walkEveryPage({
      app: await openInSupportSession(),
      design: walked,
      bar: SUPPORT,
      said: "shown",
      // A team organization on OpenBot Cloud, as the fake answers. The gate's own pages, the terms and
      // onboarding, send the visit on while nothing needs them; they are walked with their gate below.
      worldSendsOn: TEAM_ON_CLOUD[walked],
    });
  }, 600_000);

  test("the pages a gate shows in place of the app, the terms and onboarding, show it too", async () => {
    design = walked;
    gates.terms = true;
    const terms = await openInSupportSession("/terms");
    expect(terms.router.state.location.pathname).toBe("/terms");
    cleanup();
    queryClient.clear();

    gates.terms = false;
    gates.onboarding = true;
    const onboarding = await openInSupportSession("/onboarding");
    expect(onboarding.router.state.location.pathname).toBe("/onboarding");
  }, 60_000);
});
