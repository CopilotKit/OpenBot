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
import { ProactivityView } from "@/components/planning/proactivity-view";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * A BOT'S PROACTIVITY IN THE PANEL IS HEADED BY THE BOT: its orb and its name at the top, as the
 * design's panel opens it (`pIdentity`), in the title the panel's other pages use. The Bot is read as
 * getBot answers it, at the fetch boundary; the rest of the screen's reads are refused, which it
 * takes as it would from a server that doesn't answer them.
 */

const BOT_ID = "growth";
const BOT_PATH = `/api/v2/organizations/default/bots/${BOT_ID}`;
const originalFetch = globalThis.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(async () => {
  cleanup();
  await settleReactWork();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

test("the Proactivity panel names its Bot in a heading at the top", async () => {
  setCurrentOrganization("default");
  const served = getGetBotResponseMock();
  const bot = {
    ...served.bot,
    id: BOT_ID,
    name: "Growth Analyst",
    avatarSeed: "growth",
    finish: null,
  };
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost",
      );
      if (url.pathname === BOT_PATH) return Response.json({ ...served, bot });
      return new Response(
        JSON.stringify({ status: 404, code: "NOT_FOUND", title: "NOT_FOUND" }),
        {
          status: 404,
          headers: { "content-type": "application/problem+json" },
        },
      );
    },
    { preconnect: originalFetch.preconnect },
  );
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => <ProactivityView botId={BOT_ID} chat={null} />,
      }),
    ]),
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const heading = await waitFor(
    () => view.getByRole("heading", { level: 2, name: "Growth Analyst" }),
    { timeout: 10_000 },
  );
  // First on the page, before the screen's own sections.
  const page = view.container.querySelector('[data-plan-view="proactivity"]');
  expect(page?.querySelector("h2, h3")).toBe(heading);
}, 30_000);
