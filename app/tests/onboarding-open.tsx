import { expect } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { render, waitFor } from "@testing-library/react";
import { MotionConfig } from "motion/react";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as OnboardingRoute } from "@/routes/_authed/onboarding";

/**
 * Onboarding at an address, under a router with home and Settings beside it, with "reduce motion"
 * on unless asked otherwise so every part of a step is there at once. For the step tests.
 */
export function openOnboarding(path: string, { motion = false } = {}) {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const authedRoute = createRoute({
    id: "/_authed",
    getParentRoute: () => rootRoute,
    component: Outlet,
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
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        createRoute({
          path: "/",
          getParentRoute: () => authedRoute,
          component: () => <p>Home</p>,
        }),
        createRoute({
          path: "/settings",
          getParentRoute: () => authedRoute,
          component: () => <p>Settings</p>,
        }),
        wired,
      ]),
    ]),
    history,
    context: { queryClient },
  });
  const view = render(
    <MotionConfig reducedMotion={motion ? "never" : "always"}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>
    </MotionConfig>,
  );
  return Object.assign(view, { router, history });
}

export type OnboardingView = ReturnType<typeof openOnboarding>;

/** The step in the address once it is `step`. */
export const atStep = (view: OnboardingView, step: string) =>
  waitFor(() =>
    expect((view.router.state.location.search as { step?: string }).step).toBe(
      step,
    ),
  );
