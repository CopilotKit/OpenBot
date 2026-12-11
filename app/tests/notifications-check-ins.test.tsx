import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import type { ComponentType } from "react";
import { authKeys } from "@/lib/auth/queries";
import { queryClient } from "@/query-client";
import { Route as NotificationsRoute } from "@/routes/_authed/settings/notifications";
import { PREFERENCES_PATH, preferencesResponse } from "./accounts-api";
import { answerBotsList } from "./bots-api";
import { notificationsResponse } from "./notifications-api";
import { CHECK_INS_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Settings → Notifications holds the one switch for check-ins from all of a person's Bots, as the
 * page's first section. The Routines page no longer draws it.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function serving() {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path === PREFERENCES_PATH)
      return preferencesResponse({
        preferences: {
          messageListEmphasis: "thread",
          selfHostBannerDismissed: true,
          narration: null,
          skin: "openbot",
          proactive: "on",
        },
      });
    if (pathOf(path) === CHECK_INS_PATH)
      return Response.json({ nextCursor: null, checkIns: [], allowed: true });
    const bots = answerBotsList(path, init, { visible: [] });
    if (bots) return bots;
    return (
      notificationsResponse(init?.method ?? "GET", path, {}) ??
      Response.json({}, { status: 404 })
    );
  }) as unknown as typeof fetch;
}

/*
 * The switch moved to the Chief of Staff's settings (Proactivity 2). Notifications keeps a row, first,
 * that says whether it is on and opens the screen it lives on, and has no switch of its own: the same
 * setting on two screens is what the route-tree test refuses.
 */
test("Settings → Notifications keeps a Proactivity row, first, opening the Chief of Staff's settings", async () => {
  serving();
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "alice",
    email: "alice@example.com",
    name: "Alice",
    role: "user",
  });
  const Page = NotificationsRoute.options.component as ComponentType;
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <Page /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const row = await view.findByRole("link", {
    name: /Proactivity and your Chief of Staff/,
  });
  expect(row.getAttribute("href")).toBe("/chief-of-staff/settings");
  await view.findByText("On for all your Bots.");
  expect(
    view.queryByRole("switch", { name: "Proactivity for all your Bots" }),
  ).toBeNull();
  // The section is the first one on the page, titled Proactivity.
  const sections = view.container.querySelectorAll("section");
  expect(sections[0]?.querySelector("h2")?.textContent).toBe("Proactivity");
});
