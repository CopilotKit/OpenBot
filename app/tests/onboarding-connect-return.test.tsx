import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import { UnlessOnboarding } from "@/components/onboarding/connected-tab";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AuthedRoute, onboardingLetsThrough } from "@/routes/_authed";
import { serveOnboarding } from "./onboarding-api";
import { settleReactWork } from "./settle-react-work";

/**
 * An app's sign-in, opened in a new tab from Your apps, comes back to the app's page under
 * Connections while onboarding is still open. The onboarding gate lets that one page through, and
 * only in the tab the sign-in was opened in: it confirms the account, as the app's page does, and
 * says "Connected. You can close this tab." Any other page still goes to onboarding, and the terms
 * still come first.
 */

const NOTE = "openbot:connect-return";

describe("what the onboarding gate lets through", () => {
  test("the app's page this tab's sign-in was opened for", () => {
    expect(
      onboardingLetsThrough(
        { pathname: "/connections/composio-gmail" },
        "composio-gmail",
      ),
    ).toBe(true);
  });
  test("not another app's page, and not without the sign-in", () => {
    expect(
      onboardingLetsThrough(
        { pathname: "/connections/composio-slack" },
        "composio-gmail",
      ),
    ).toBe(false);
    expect(
      onboardingLetsThrough({ pathname: "/connections/composio-gmail" }, null),
    ).toBe(false);
  });
  test("the list only when a sign-in or a verifier reports back to it", () => {
    expect(
      onboardingLetsThrough(
        { pathname: "/connections", search: { connected: "failed" } },
        null,
      ),
    ).toBe(true);
    expect(
      onboardingLetsThrough(
        { pathname: "/connections", search: { authorized: "no-attempt" } },
        null,
      ),
    ).toBe(true);
    expect(
      onboardingLetsThrough({ pathname: "/connections", search: {} }, null),
    ).toBe(false);
  });
  test("nothing else", () => {
    expect(
      onboardingLetsThrough({ pathname: "/settings" }, "composio-gmail"),
    ).toBe(false);
    expect(
      onboardingLetsThrough(
        { pathname: "/connections/composio-gmail/more" },
        "composio-gmail",
      ),
    ).toBe(false);
  });
});

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = globalThis.fetch;
const defaults = queryClient.getDefaultOptions();
beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
  sessionStorage.clear();
});

/** This tab was opened for `app`'s sign-in, from Your apps. */
const openedFor = (app: string) =>
  sessionStorage.setItem(
    NOTE,
    JSON.stringify({ app, path: "/onboarding?step=apps" }),
  );

/** The real gate, in front of stub pages; Connections drawn the way `_app` draws it. */
function openApp(start: string) {
  const root = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const gate = AuthedRoute.options as unknown as Record<string, unknown>;
  const authed = createRoute({
    id: "_authed",
    getParentRoute: () => root,
    component: Outlet,
    ...{ beforeLoad: gate.beforeLoad },
  } as never) as unknown as AnyRoute;
  const page = (path: string, text: string) =>
    createRoute({
      getParentRoute: () => authed,
      path,
      component: () => (
        <UnlessOnboarding>
          <p>{text}</p>
        </UnlessOnboarding>
      ),
    } as never) as unknown as AnyRoute;
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([
        page("/", "Home"),
        page("/settings", "Settings"),
        page("/onboarding", "Onboarding"),
        page("/terms", "Terms"),
        page("/connections", "Connections"),
        page("/connections/$key", "The app's page"),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
    context: { queryClient },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { router, page: within(document.body), view };
}

const at = (app: ReturnType<typeof openApp>, path: string) =>
  waitFor(() => expect(app.router.state.location.pathname).toBe(path), {
    timeout: 3_000,
  });

test("the sign-in's page is let through while onboarding is open, confirms, and says to close the tab", async () => {
  const server = serveOnboarding("cloud-member");
  openedFor("composio-gmail");
  const app = openApp("/connections/composio-gmail");
  await app.page.findByText("Connected. You can close this tab.", undefined, {
    timeout: 3_000,
  });
  expect(app.router.state.location.pathname).toBe(
    "/connections/composio-gmail",
  );
  expect(server.confirms).toEqual(["composio-gmail"]);
  expect(app.page.queryByText("The app's page")).toBeNull();
  // Not a place to leave from: onboarding's Sign out is in the other tab.
  expect(app.page.queryByRole("button", { name: "Sign out" })).toBeNull();
});

/** As a Home Screen web app on an iPhone: one window, where the sign-in ran. */
function asHomeScreenApp(): () => void {
  const agent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
  });
  Object.defineProperty(navigator, "standalone", {
    configurable: true,
    value: true,
  });
  return () => {
    if (agent) Object.defineProperty(navigator, "userAgent", agent);
    else delete (navigator as { userAgent?: string }).userAgent;
    delete (navigator as { standalone?: boolean }).standalone;
  };
}

test("in a Home Screen web app the one window goes back to onboarding once connected, never told to close", async () => {
  const restore = asHomeScreenApp();
  try {
    serveOnboarding("cloud-member");
    openedFor("composio-gmail");
    const app = openApp("/connections/composio-gmail");
    await waitFor(
      () =>
        expect(app.router.state.location.href).toBe("/onboarding?step=apps"),
      { timeout: 3_000 },
    );
    expect(
      app.page.queryByText("Connected. You can close this tab."),
    ).toBeNull();
  } finally {
    restore();
  }
});

test("a tab opened for the sign-in closes itself once connected, back to onboarding's tab", async () => {
  const close = window.close;
  let closed = 0;
  window.close = () => {
    closed += 1;
  };
  try {
    serveOnboarding("cloud-member");
    openedFor("composio-gmail");
    const app = openApp("/connections/composio-gmail");
    await app.page.findByText("Connected. You can close this tab.", undefined, {
      timeout: 3_000,
    });
    await waitFor(() => expect(closed).toBe(1));
  } finally {
    window.close = close;
  }
});

test("a failed sign-in says so, and stays", async () => {
  serveOnboarding("cloud-member");
  const app = openApp("/connections?connected=failed");
  await app.page.findByText(
    "Couldn't connect that account. Close this tab and try again.",
    undefined,
    { timeout: 3_000 },
  );
});

test("an app's page with no sign-in in this tab still goes to onboarding", async () => {
  serveOnboarding("cloud-member");
  const app = openApp("/connections/composio-gmail");
  await at(app, "/onboarding");
});

test("Connections without a report, and Settings, still go to onboarding", async () => {
  serveOnboarding("cloud-member");
  openedFor("composio-gmail");
  const list = openApp("/connections");
  await at(list, "/onboarding");
  cleanup();
  const settings = openApp("/settings");
  await at(settings, "/onboarding");
});

test("the terms still come first", async () => {
  serveOnboarding("cloud-member", {
    terms: { version: "2026-12-01", accepted: "2026-11-01" },
  });
  openedFor("composio-gmail");
  const app = openApp("/connections/composio-gmail");
  await at(app, "/terms");
});

test("with onboarding finished, the app's page is drawn as always", async () => {
  serveOnboarding("cloud-member", {
    user: { completedAt: "2026-11-01T09:00:00.000Z", step: 16 },
  });
  openedFor("composio-gmail");
  const app = openApp("/connections/composio-gmail");
  await app.page.findByText("The app's page", undefined, { timeout: 3_000 });
});
