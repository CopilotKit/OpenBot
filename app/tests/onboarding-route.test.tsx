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
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { MotionConfig } from "motion/react";
import { redesignQueryOptions } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as OnboardingRoute } from "@/routes/_authed/onboarding";
import { DEPLOYMENT_PATH } from "./admin-settings-api";
import { type OnboardingServer, serveOnboarding } from "./onboarding-api";
import { atStep, openOnboarding } from "./onboarding-open";
import { settleReactWork } from "./settle-react-work";

/**
 * Where somebody is in onboarding lives in the address (`?step=<id>`), every move is saved with
 * the step's own number, and the steps are decided once, on arrival, from every answer the server
 * gives, never from a missing one. Each step's own screen has its own tests; here every screen is
 * found by `data-onboarding-step`.
 */

beforeAll(() =>
  GlobalRegistrator.register({
    url: "http://localhost:3010",
    settings: { navigation: { disableChildFrameNavigation: true } },
  }),
);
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

function open(path: string, given?: ReturnType<typeof createMemoryHistory>) {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const authedRoute = createRoute({
    id: "/_authed",
    getParentRoute: () => rootRoute,
    component: Outlet,
  });
  const homeRoute = createRoute({
    path: "/",
    getParentRoute: () => authedRoute,
    component: () => <p>Home</p>,
  });
  const settingsRoute = createRoute({
    path: "/settings",
    getParentRoute: () => authedRoute,
    component: () => <p>Settings</p>,
  });
  const wired = (
    OnboardingRoute as unknown as {
      update: (options: unknown) => typeof OnboardingRoute;
    }
  ).update({
    id: "/onboarding",
    path: "/onboarding",
    getParentRoute: () => authedRoute,
  });
  const history = given ?? createMemoryHistory({ initialEntries: [path] });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([homeRoute, settingsRoute, wired]),
    ]),
    history,
    context: { queryClient },
  });
  const view = render(
    // The steps' motion is not what these tests are about: every part is there at once.
    <MotionConfig reducedMotion="always">
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>
    </MotionConfig>,
  );
  return Object.assign(view, { router, history });
}

type View = ReturnType<typeof open>;

const searchOf = (view: View) =>
  view.router.state.location.search as { step?: string };

/** The step on screen, once one is. */
const onStep = (view: View, step: string) =>
  waitFor(() => {
    const found = view.container.querySelector("[data-onboarding-step]");
    expect(found?.getAttribute("data-onboarding-step")).toBe(step);
    return found as HTMLElement;
  });

/** The on-screen step's own Continue, once it can be pressed. */
async function pressContinue(
  view: View,
  name: RegExp | string = /^(Continue|Skip for now)$/,
) {
  const button = await waitFor(() => {
    const found = Array.from(
      view.container.querySelectorAll<HTMLButtonElement>(
        "[data-onboarding-step] button",
      ),
    ).find((each) =>
      typeof name === "string"
        ? each.textContent === name
        : name.test(each.textContent ?? ""),
    );
    if (!found) throw new Error("no Continue");
    expect(found.disabled).toBe(false);
    return found;
  });
  fireEvent.click(button);
}

let server: OnboardingServer;

test("arriving without a step writes the first one into the address, in place, and saves it", async () => {
  server = serveOnboarding("cloud-owner");
  const view = open("/onboarding");
  await onStep(view, "about");
  await waitFor(() => expect(searchOf(view).step).toBe("about"));
  expect(view.history.length).toBe(1);
  await waitFor(() => expect(server.saves).toEqual([11]));
});

test("where there are no terms, Welcome comes first and is saved as 10", async () => {
  server = serveOnboarding("company-admin");
  const view = open("/onboarding");
  await onStep(view, "welcome");
  await waitFor(() => expect(server.saves).toEqual([10]));
});

test("Cloud progress counts the welcome and keeps the workspace preview passive", async () => {
  server = serveOnboarding("cloud-owner");
  const view = open("/onboarding?step=about");
  const progress = await view.findByRole("progressbar", {
    name: "Setup progress",
  });
  expect(progress.getAttribute("aria-valuenow")).toBe("2");
  const preview = view.container.querySelector("[data-workspace-preview]");
  expect(preview?.closest("[inert]")).not.toBeNull();
});

test("Continue adds the next step to the address and to history, and saves it", async () => {
  server = serveOnboarding("cloud-owner");
  const view = open("/onboarding?step=about");
  await onStep(view, "about");
  await pressContinue(view);
  await onStep(view, "ai");
  expect(searchOf(view).step).toBe("ai");
  expect(view.history.length).toBe(2);
  await waitFor(() => expect(server.saves).toContain(12));
});

test("browser Back goes to the step before, not out of onboarding", async () => {
  server = serveOnboarding("cloud-member");
  const view = open("/onboarding?step=about");
  await pressContinue(view);
  await onStep(view, "apps");
  act(() => view.history.back());
  await onStep(view, "about");
});

test("keyboard focus follows the active setup step during rapid navigation", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=about", { motion: true });
  const next = await view.findByRole("button", { name: "Continue" });
  next.focus();
  fireEvent.click(next);
  await atStep(view, "apps");
  const heading = view.getByRole("heading", { level: 1 });
  expect(heading.closest('[data-onboarding-step="apps"]')).not.toBeNull();
  expect(document.activeElement).toBe(heading);
  fireEvent.click(view.getByRole("button", { name: "Back" }));
  await atStep(view, "about");
  expect(document.activeElement).toBe(
    view.getByRole("heading", { name: "What should we call you?" }),
  );
});

test("a reload stays on the step in the address", async () => {
  server = serveOnboarding("cloud-member");
  const view = open("/onboarding?step=apps");
  await onStep(view, "apps");
  expect(searchOf(view).step).toBe("apps");
});

test("arriving with no step opens the one the server saved", async () => {
  server = serveOnboarding("cloud-member", { user: { step: 14 } });
  const view = open("/onboarding");
  await onStep(view, "preferences");
});

test("a step saved by the old wizard starts again at the first step", async () => {
  server = serveOnboarding("cloud-member", { user: { step: 3 } });
  const view = open("/onboarding");
  await onStep(view, "about");
});

test("a step this person doesn't have reads as the next one they have", async () => {
  // A company's own OpenBot has no OpenBot for Business.
  server = serveOnboarding("company-member");
  const view = open("/onboarding?step=business");
  await onStep(view, "task");
  await waitFor(() => expect(searchOf(view).step).toBe("task"));
});

test("a step that isn't one is ignored", async () => {
  server = serveOnboarding("cloud-member");
  const view = open("/onboarding?step=selfhost");
  await onStep(view, "about");
});

test("on OpenBot Cloud, no step after Your AI is reachable until an AI is connected", async () => {
  server = serveOnboarding("cloud-owner");
  const view = open("/onboarding?step=apps");
  await onStep(view, "ai");
  expect(
    (view.getByRole("button", { name: "Continue" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

// The signed-in gate has already decided the design when onboarding opens. Its own read
// of deployment capabilities still has to succeed before any step is known.
for (const redesign of [false, true]) {
  const design = redesign ? "new" : "current";
  test(`a failed deployment read holds the steps until Try again succeeds in the ${design} design`, async () => {
    server = serveOnboarding("cloud-member");
    queryClient.setQueryData(redesignQueryOptions().queryKey, redesign);
    server.failing.add("deployment");
    const view = open("/onboarding?step=about");
    const retry = await view.findByRole("button", { name: "Try again" });
    expect(view.getByRole("alert")).toBeTruthy();
    expect(view.container.querySelector("[data-onboarding-step]")).toBeNull();
    expect(server.saves).toEqual([]);
    const attempts = () =>
      server.requests.filter((read) => read === `GET ${DEPLOYMENT_PATH}`)
        .length;
    const failed = attempts();
    expect(failed).toBeGreaterThan(0);
    server.failing.delete("deployment");
    fireEvent.click(retry);
    await onStep(view, "about");
    expect(attempts()).toBeGreaterThan(failed);
    expect(view.container.querySelector("[data-first-visit]") !== null).toBe(
      redesign,
    );
  });

  test(`OpenBot for Business waits for its deployment answer in the ${design} design`, async () => {
    server = serveOnboarding("desktop");
    queryClient.setQueryData(redesignQueryOptions().queryKey, redesign);
    server.failing.add("deployment");
    const view = open("/onboarding?step=business");
    await view.findByRole("button", { name: "Try again" });
    expect(view.container.querySelector("[data-onboarding-step]")).toBeNull();
    expect(server.saves).toEqual([]);
  });
}

test("an AI connected on Your AI, then a reload, stays on Your AI with Continue there to press", async () => {
  server = serveOnboarding("cloud-owner");
  const first = open("/onboarding?step=ai");
  await onStep(first, "ai");
  server.state.personalAi = {
    uses: "organization",
    required: true,
    available: true,
  };
  server.state.organizationAi = {
    ready: true,
    editable: true,
    source: "stored",
  };
  cleanup();
  queryClient.clear();
  const again = open("/onboarding?step=ai");
  await onStep(again, "ai");
  await pressContinue(again, "Continue");
  await onStep(again, "apps");
});

test("saved at Your AI, then in an organization whose AI everyone uses, opens the step after it", async () => {
  // As after "Or work in another organization": the saved step is Your AI, the address has none.
  server = serveOnboarding("cloud-member", { user: { step: 12 } });
  const view = open("/onboarding");
  await onStep(view, "apps");
});

test("somebody who finished, whose runs have no AI on Cloud, has only Your AI, and Continue goes where they were headed", async () => {
  server = serveOnboarding("cloud-member", {
    user: { step: 15, completedAt: "2026-11-01T00:00:00Z" },
    personalAi: { uses: "none", required: true, available: true },
    organizationAi: { ready: false, editable: false, source: "none" },
  });
  const view = open("/onboarding?step=ai&next=%2Fsettings");
  await onStep(view, "ai");
  server.state.personalAi = {
    uses: "personal",
    required: true,
    available: true,
  };
  await queryClient.invalidateQueries();
  await pressContinue(view, "Continue");
  await view.findByText("Settings");
  expect(server.completions).toBe(0);
  expect(server.saves).toEqual([]);
});

test("the first task finishes onboarding and opens the app", async () => {
  server = serveOnboarding("cloud-member", { user: { step: 15 } });
  const view = open("/onboarding");
  await onStep(view, "task");
  fireEvent.click(
    await view.findByRole("radio", {
      name: "Research the latest news in my industry and summarize it",
    }),
  );
  fireEvent.click(view.getByRole("button", { name: "Start task" }));
  await view.findByText("Home");
  expect(server.completions).toBe(1);
});
