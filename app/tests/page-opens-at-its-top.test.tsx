import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, within } from "@testing-library/react";
import { PageShell } from "@/components/layout/page-shell";

/**
 * Another page opens at its top, as a browser opens one.
 *
 * Two Bots are one route with other params, so the page's scroller is kept from one to the next.
 * Since Duplicate draws the copy's page at once from what the server answered, the copy opened
 * where the original had been scrolled to (its Manage rows, at the bottom) instead of at its name.
 * Changing only the search (a sheet opening over the page) is the same page and keeps its place.
 */

beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});
afterEach(() => cleanup());
afterAll(() => {
  if (GlobalRegistrator.isRegistered) GlobalRegistrator.unregister();
});

// The rendered page's queries (the global `screen` is bound before happy-dom is registered).
let screen: ReturnType<typeof within>;

function openBots(start: string) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const bot = createRoute({
    getParentRoute: () => root,
    path: "/bots/$agentId",
    validateSearch: (search: Record<string, unknown>) => ({
      sheet: typeof search.sheet === "string" ? search.sheet : undefined,
    }),
    component: function BotPage() {
      const { agentId } = bot.useParams();
      return (
        <PageShell title={`Bot ${agentId}`}>
          <p>Rows of {agentId}</p>
        </PageShell>
      );
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([bot]),
    history: createMemoryHistory({ initialEntries: [start] }),
  });
  const view = render(<RouterProvider router={router as never} />);
  screen = within(view.baseElement);
  return router;
}

/** The page's scroller: the element the column sits in. */
function scroller(): HTMLElement {
  const rows = screen.getByText(/^Rows of/);
  const element = rows.closest(".overflow-y-auto");
  if (!(element instanceof HTMLElement)) throw new Error("no scroller");
  return element;
}

test("another Bot's page opens at its top", async () => {
  const router = openBots("/bots/original");
  await screen.findByText("Rows of original");
  scroller().scrollTop = 640;
  expect(scroller().scrollTop).toBe(640);

  await act(() =>
    router.navigate({ to: "/bots/$agentId", params: { agentId: "copy" } }),
  );
  await screen.findByText("Rows of copy");
  expect(scroller().scrollTop).toBe(0);
});

test("a change of search alone keeps the page where it was", async () => {
  const router = openBots("/bots/original");
  await screen.findByText("Rows of original");
  scroller().scrollTop = 640;

  await act(() =>
    router.navigate({
      to: "/bots/$agentId",
      params: { agentId: "original" },
      // This test's own route, not the app's: typed against the app's routes, its search is another's.
      search: { sheet: "new" } as never,
    }),
  );
  expect(scroller().scrollTop).toBe(640);
});
