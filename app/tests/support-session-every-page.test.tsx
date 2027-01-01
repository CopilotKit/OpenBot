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
  type AnyRoute,
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { getGetPersonalAiConnectionResponseMock } from "@/lib/api/generated/models/models.msw";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { ListOrganizationsResponse } from "@/lib/api/generated/organizations/organizations.zod";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import { settleReactWork } from "./settle-react-work";

/*
 * A SUPPORT SESSION'S BAR IS ON EVERY PAGE IT CAN REACH.
 *
 * The app as it ships (its generated route tree, its real sign-in gate, frames and pages), opened in
 * a tab the server's support entry marked, against a fake of OpenBot's API at the fetch boundary that
 * answers who is signed in, the gates and the support session, and refuses everything else. Every
 * page behind sign-in is visited, the route tree's own list of them, so a route added tomorrow is
 * walked without anybody adding it here. On each, the bar is there exactly once, found by its role
 * and name: drawn by the page's frame where it has one, and over the page where it hasn't
 * (`SupportSessionLayer`), its error page included, as a page whose reads were all refused shows.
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

function answer(path: string): Response {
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
            role: "admin",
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

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => {
  gates.terms = false;
  gates.onboarding = false;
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

/** Every page behind sign-in, as the generated route tree lists them, at an address that opens it. */
function pagesBehindSignIn(): string[] {
  const router = createRouter({ routeTree, context: {} as never });
  const routes = Object.values(router.routesById) as AnyRoute[];
  const leaves = routes.filter(
    (route) =>
      route.id.startsWith("/_authed/") &&
      // The catch-all for an address with no page (`_authed/_app/$.tsx`) is no page of its own.
      route.id !== "/_authed/_app/$" &&
      !routes.some((other) => other.parentRoute === route),
  );
  return [
    ...new Set(
      leaves.map(
        (route) =>
          route.fullPath.replace(/\$[A-Za-z]*\b/g, "x").replace(/\/$/, "") ||
          "/",
      ),
    ),
  ].sort();
}

test("the route tree lists the pages a support session reaches, the frames' and the rest", () => {
  const pages = pagesBehindSignIn();
  // Under the app's frame, Admin's and Settings', and pages drawn without one.
  for (const page of ["/", "/admin/support-access", "/onboarding", "/terms"])
    expect(pages).toContain(page);
  expect(pages.some((page) => page.startsWith("/settings/"))).toBeTrue();
});

/**
 * Opens the app in a tab the server's support entry marked, visits each page, and gives back each
 * that didn't show the bar exactly once, and where each visit landed.
 */
async function walk(pages: string[]) {
  // The server's entry marked this tab: it asks for its support session from here on.
  window.sessionStorage.setItem("openbot.support-session", "entered");
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [pages[0] ?? "/"] }),
    context: { queryClient },
    defaultErrorComponent: ReportedErrorComponent,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );

  const missing: string[] = [];
  const landed: string[] = [];
  for (const page of pages) {
    await act(() => router.navigate({ to: page } as never));
    landed.push(router.state.location.pathname);
    try {
      await waitFor(
        () =>
          expect(
            view.getAllByRole("complementary", { name: "Support session" }),
          ).toHaveLength(1),
        { timeout: 3_000 },
      );
    } catch {
      missing.push(
        `${page} (at ${router.state.location.pathname}): ${
          view.queryAllByRole("complementary", { name: "Support session" })
            .length
        } bars`,
      );
    }
  }
  return { missing, landed };
}

test("every page behind sign-in shows the support session's bar, once", async () => {
  const pages = pagesBehindSignIn();
  const { missing, landed } = await walk(pages);
  expect(missing).toEqual([]);
  // Walked, not sent elsewhere: most visits opened the page they asked for. The rest are old
  // addresses that send the visit on, and the gate's own pages, walked in the next test.
  const opened = pages.filter((page, index) => landed[index] === page);
  expect(opened.length).toBeGreaterThan(pages.length * 0.7);
}, 600_000);

test("the pages a gate shows in place of the app, the terms and onboarding, show it too", async () => {
  gates.terms = true;
  const terms = await walk(["/terms"]);
  expect(terms.landed).toEqual(["/terms"]);
  expect(terms.missing).toEqual([]);
  cleanup();
  queryClient.clear();

  gates.terms = false;
  gates.onboarding = true;
  const onboarding = await walk(["/onboarding"]);
  expect(onboarding.landed).toEqual(["/onboarding"]);
  expect(onboarding.missing).toEqual([]);
}, 60_000);
