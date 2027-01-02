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
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MotionConfig } from "motion/react";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as OnboardingRoute } from "@/routes/_authed/onboarding";
import { Route as TermsRoute } from "@/routes/_authed/terms";
import { serveOnboarding } from "./onboarding-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Sign out sits at the top right of the page on every onboarding screen and on the terms, where
 * somebody signed in. It belongs to the page, not to a step: one per screen, after the step in the
 * page, so the keyboard reaches the step first.
 */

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
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

/** Onboarding and the terms, with home and the sign-in screen beside them. Reduce motion on. */
function open(path: string) {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const authedRoute = createRoute({
    id: "/_authed",
    getParentRoute: () => rootRoute,
    component: Outlet,
  });
  const mounted = <T,>(route: T, at: string) =>
    (route as unknown as { update: (options: unknown) => T }).update({
      id: at,
      path: at,
      getParentRoute: () => authedRoute,
    });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        path: "/sign",
        getParentRoute: () => rootRoute,
        component: () => <p>Sign in</p>,
      }),
      authedRoute.addChildren([
        createRoute({
          path: "/",
          getParentRoute: () => authedRoute,
          component: () => <p>Home</p>,
        }),
        mounted(TermsRoute, "/terms") as never,
        mounted(OnboardingRoute, "/onboarding") as never,
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { queryClient },
  });
  const view = render(
    <MotionConfig reducedMotion="always">
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>
    </MotionConfig>,
  );
  return Object.assign(view, { router });
}

const follows = (first: Element, then: Element) =>
  (first.compareDocumentPosition(then) & Node.DOCUMENT_POSITION_FOLLOWING) !==
  0;

test("every step of a signed-in setup has Sign out, and pressing it signs out", async () => {
  const server = serveOnboarding("cloud-owner");
  const view = open("/onboarding?step=about");
  await view.findByRole("heading", { name: "What should we call you?" });
  const button = await view.findByRole("button", { name: "Sign out" });
  expect(button.hasAttribute("data-onboarding-sign-out")).toBe(true);
  fireEvent.click(button);
  await waitFor(() => expect(server.signOuts).toBe(1));
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/sign"),
  );
});

test("OpenBot run by one person with no sign-in has no Sign out", async () => {
  serveOnboarding("desktop");
  const view = open("/onboarding?step=about");
  await view.findByRole("heading", { name: "What should we call you?" });
  await view.findByRole("button", { name: "Continue" });
  expect(view.queryByRole("button", { name: "Sign out" })).toBeNull();
});

test("Sign out comes after the step in the page, so Tab reaches the step first", async () => {
  serveOnboarding("cloud-owner");
  const view = open("/onboarding?step=about");
  await view.findByRole("heading", { name: "What should we call you?" });
  const signOut = await view.findByRole("button", { name: "Sign out" });
  const next = await view.findByRole("button", { name: "Continue" });
  expect(follows(next, signOut)).toBe(true);
});

test("a sign-out the server could not finish leaves Sign out usable and the step in place", async () => {
  const server = serveOnboarding("cloud-owner");
  server.failing.add("sign-out");
  const view = open("/onboarding?step=about");
  await view.findByRole("heading", { name: "What should we call you?" });
  const button = await view.findByRole("button", { name: "Sign out" });
  fireEvent.click(button);
  await waitFor(() =>
    expect(server.requests).toContain("POST /api/auth/sign-out"),
  );
  await waitFor(() =>
    expect((button as HTMLButtonElement).disabled).toBe(false),
  );
  expect(view.getByRole("button", { name: "Sign out" })).toBe(button);
  expect(
    view.getByRole("heading", { name: "What should we call you?" }),
  ).toBeTruthy();
  expect(view.router.state.location.pathname).toBe("/onboarding");
});

test("the failed-setup state has Sign out too", async () => {
  const server = serveOnboarding("cloud-owner");
  server.failing.add("apps");
  const view = open("/onboarding?step=about");
  await view.findByRole("button", { name: "Try again" });
  expect(await view.findByRole("button", { name: "Sign out" })).toBeTruthy();
});

test("the terms card has no Sign out of its own, and the page has one", async () => {
  serveOnboarding("cloud-owner", {
    terms: { version: "2026-12-01", accepted: null },
  });
  const view = open("/terms");
  fireEvent.click(await view.findByRole("button", { name: "Get started" }));
  await view.findByRole("checkbox", {
    name: "I agree to the Terms of Service and Acceptable Use Policy",
  });
  const buttons = await view.findAllByRole("button", { name: "Sign out" });
  expect(buttons).toHaveLength(1);
  expect(buttons[0].closest("[data-terms-card]")).toBeNull();
  expect(buttons[0].hasAttribute("data-onboarding-sign-out")).toBe(true);
});
