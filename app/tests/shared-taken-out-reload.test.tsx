/**
 * Taken out of a shared conversation, then opening it again (a reload, a link, the back button): the
 * server answers not found, as it does for one that was deleted, and the page no longer knows it was
 * shared. To a person offered shared conversations it says they no longer have access, with the way
 * back, as it does while it is open; not "This conversation was deleted", which was wrong for Ines in
 * the shared conversations end-to-end run (16 Dec 2026). Slack and Google Docs open a link to
 * something taken from you on a "no access" page the same way. Anybody else keeps today's page.
 *
 * The group conversation's real route under the app's layout ids, on the app's one query client.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as GroupRoute } from "@/routes/_authed/_app/group/$channelId";
import { ME_PATH, meResponse } from "./accounts-api";
import { ORGANIZATION_PATH, problem } from "./conversations-api";

const CHANNEL = "shared-taken-out-reload";
const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
let offered = true;
const originalFetch = globalThis.fetch;
let originalOrganization: string | undefined;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:53112/" });
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(HERE);
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(String(input), "http://127.0.0.1:53112");
      if (url.pathname.endsWith("/deployment"))
        return Response.json({
          edition: "team",
          generativeUi: true,
          selfHostBanner: false,
          localEvaluation: false,
          sharedConversations: offered,
        });
      if (url.pathname === ME_PATH)
        return meResponse({
          user: { id: "ines", role: "user", email: "ines@example.test" },
        });
      // An OpenBot that keeps one organization has no list of them: not in any other of hers.
      if (url.pathname.endsWith("/organizations"))
        return new Response(null, { status: 404 });
      // Taken out: everything about the conversation is not found for her.
      return problem(
        404,
        "Couldn't find that conversation.",
        "CONVERSATION_NOT_FOUND",
      );
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  globalThis.fetch = originalFetch;
  setCurrentOrganization(originalOrganization);
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

/*
 * TanStack's generated tree wires a file route with update({ id, path, getParentRoute })
 * (app/src/routeTree.gen.ts); the update type tests see leaves those fields out, hence the cast.
 */
const rootRoute = createRootRoute({ component: Outlet });
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  component: Outlet,
});
const appRoute = createRoute({
  id: "/_app",
  getParentRoute: () => authedRoute,
  component: Outlet,
});
const conversationRoute = GroupRoute.update({
  id: "/group/$channelId",
  path: "/group/$channelId",
  getParentRoute: () => appRoute,
} as Parameters<typeof GroupRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
});

function opened() {
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([appRoute.addChildren([conversationRoute])]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/group/${CHANNEL}`] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("opened again after she was taken out, it says she no longer has access", async () => {
  offered = true;
  const view = opened();
  await waitFor(
    () =>
      expect(
        view.container.querySelector("[data-slot=access-lost]"),
      ).toBeTruthy(),
    { timeout: 5_000 },
  );
  expect(view.container.querySelector("[data-slot=conversation-gone]")).toBe(
    null,
  );
  expect(
    view
      .getByRole("button", { name: "Go to your conversations" })
      .getAttribute("href"),
  ).toBe("/");
  // No box to write in.
  expect(view.queryByRole("textbox")).toBeNull();
}, 15_000);

test("somebody shared conversations aren't offered to keeps today's page", async () => {
  offered = false;
  const view = opened();
  await waitFor(
    () =>
      expect(
        view.container.querySelector("[data-slot=conversation-gone]"),
      ).toBeTruthy(),
    { timeout: 5_000 },
  );
  expect(view.container.querySelector("[data-slot=access-lost]")).toBe(null);
}, 15_000);
