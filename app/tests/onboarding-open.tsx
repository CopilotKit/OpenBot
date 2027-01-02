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
import { real, routeTreeWith } from "./real-route-ids";

/**
 * Onboarding at an address, under a router with home and Settings beside it, with "reduce motion"
 * on unless asked otherwise so every part of a step is there at once. For the step tests.
 */
export function openOnboarding(path: string, { motion = false } = {}) {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createRouter({
    // Onboarding under its real id (real-route-ids.ts), never moved out of the app's tree.
    routeTree: routeTreeWith(rootRoute, [
      createRoute({
        path: "/",
        getParentRoute: () => rootRoute,
        component: () => <p>Home</p>,
      }),
      createRoute({
        path: "/settings",
        getParentRoute: () => rootRoute,
        component: () => <p>Settings</p>,
      }),
      real(OnboardingRoute, { take: "all" }),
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
