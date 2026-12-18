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
 * The first screen a person sees. On OpenBot Cloud, the terms page: "Welcome to OpenBot", the
 * training line struck out, the terms card, and the promise. A changed version shows only the card,
 * under a heading that says the terms changed. Where there are no terms, onboarding's Welcome says
 * where the data stays.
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

function open(path: string, motion: "always" | "never" = "always") {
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
    <MotionConfig reducedMotion={motion}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>
    </MotionConfig>,
  );
  return Object.assign(view, { router });
}

const PROMISE = "We'll never sell your data or use it for training purposes.";

test("Get started reveals the unchecked agreement with the same example", async () => {
  serveOnboarding("cloud-owner", {
    terms: { version: "2026-12-01", accepted: null },
  });
  const view = open("/terms");
  await view.findByRole("heading", { name: "Welcome to OpenBot" });
  expect(view.queryByRole("checkbox")).toBeNull();
  const preview = view.container.querySelector("[data-workspace-preview]");
  fireEvent.click(await view.findByRole("button", { name: "Get started" }));
  expect(document.activeElement).toBe(
    await view.findByRole("heading", { name: "Before you get started" }),
  );
  const box = await view.findByRole("checkbox");
  expect(box.getAttribute("aria-checked")).toBe("false");
  expect(view.container.querySelector("[data-workspace-preview]")).toBe(
    preview,
  );
  await view.findByText(PROMISE);
  fireEvent.click(box);
  fireEvent.click(view.getByRole("button", { name: "Back" }));
  expect(document.activeElement).toBe(
    view.getByRole("button", { name: "Get started" }),
  );
  fireEvent.click(await view.findByRole("button", { name: "Get started" }));
  expect((await view.findByRole("checkbox")).getAttribute("aria-checked")).toBe(
    "false",
  );
});

test("Continue waits for the tick, and agrees to the version shown", async () => {
  const server = serveOnboarding("cloud-owner", {
    terms: { version: "2026-12-01", accepted: null },
  });
  const view = open("/terms");
  fireEvent.click(await view.findByRole("button", { name: "Get started" }));
  const continueButton = await view.findByRole("button", {
    name: "Agree and continue",
  });
  expect((continueButton as HTMLButtonElement).disabled).toBe(true);
  expect(await view.findByRole("button", { name: "Sign out" })).toBeTruthy();
  fireEvent.click(
    await view.findByRole("checkbox", {
      name: "I agree to the Terms of Service and Acceptable Use Policy",
    }),
  );
  await waitFor(() =>
    expect((continueButton as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(continueButton);
  await waitFor(() => expect(server.accepted).toBe(1));
  expect(server.state.terms?.accepted).toBe("2026-12-01");
});

test("a changed version shows only the card, under a heading that says the terms changed", async () => {
  serveOnboarding("cloud-owner", {
    terms: { version: "2027-01-01", accepted: "2026-12-01" },
  });
  const view = open("/terms");
  await view.findByRole("heading", {
    level: 1,
    name: "The terms have changed",
  });
  await view.findByRole("checkbox", {
    name: "I agree to the Terms of Service and Acceptable Use Policy",
  });
  expect(view.queryByLabelText("Welcome to OpenBot")).toBeNull();
  expect(view.container.querySelector("del")).toBeNull();
  expect(view.queryByLabelText(PROMISE)).toBeNull();
});

test("Welcome on OpenBot Desktop says the data stays on this computer", async () => {
  serveOnboarding("desktop");
  const view = open("/onboarding?step=welcome");
  await view.findByRole("heading", { level: 1, name: "Welcome to OpenBot" });
  await view.findByText("Your data stays on this computer.");
  expect(
    view.queryByText("Your data stays on your company's servers."),
  ).toBeNull();
});

test("the team edition run by one person alone keeps its data on this computer", async () => {
  serveOnboarding("company-admin", {
    deployment: {
      edition: "team",
      localEvaluation: true,
      botComputers: true,
      generativeUi: true,
    },
  });
  const view = open("/onboarding?step=welcome");
  await view.findByRole("heading", { level: 1, name: "Welcome to OpenBot" });
  await view.findByText("Your data stays on this computer.");
  expect(
    view.queryByText("Your data stays on your company's servers."),
  ).toBeNull();
});

test("Welcome on a company's OpenBot says the data stays on its servers, and Continue moves on", async () => {
  serveOnboarding("company-admin");
  const view = open("/onboarding?step=welcome");
  await view.findByText("Your data stays on your company's servers.");
  fireEvent.click(await view.findByRole("button", { name: "Get started" }));
  await waitFor(() =>
    expect((view.router.state.location.search as { step?: string }).step).toBe(
      "about",
    ),
  );
});

test("Get started is usable on the first frame with motion enabled", async () => {
  serveOnboarding("company-admin");
  const view = open("/onboarding?step=welcome", "never");
  const button = await view.findByRole("button", { name: "Get started" });
  expect(button.closest("[inert]")).toBeNull();
  expect(button.closest('[style*="opacity: 0"]')).toBeNull();
});
