import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { Route as ComposioRoute } from "@/routes/_authed/admin/plugins/composio";
import { APP_DIRECTORY_PATH, APP_SETUP_PATH } from "./apps-api";
import { real, routeTreeWith } from "./real-route-ids";

/**
 * A FAILED getAppSetup READ SAYS SO, rather than drawing a blank page.
 *
 * The route holds back until getAppSetup names the provider, and `useQuery` leaves `data`
 * undefined permanently on an error, so without its own branch the gate answers "pending" forever.
 * The directory must also stay undrawn: it would request apps from a provider nobody confirmed.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const requested: string[] = [];

function renderPicker() {
  const rootRoute = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: routeTreeWith(rootRoute, [real(ComposioRoute, { take: "all" })]),
    history: createMemoryHistory({
      initialEntries: ["/admin/plugins/composio"],
    }),
  });
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("a failed setup read renders an alert and never asks for the directory", async () => {
  requested.length = 0;
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input).split("?")[0] ?? "";
    requested.push(path);
    return new Response(JSON.stringify({ error: "boom" }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;

  const view = renderPicker();

  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain("Couldn't load the connector settings");
  expect(view.queryByLabelText("Search connectors")).toBeNull();
  expect(requested).toContain(APP_SETUP_PATH);
  expect(requested).not.toContain(APP_DIRECTORY_PATH);
});
