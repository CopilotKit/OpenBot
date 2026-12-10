import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RUNNING_POLL_MS } from "@/lib/imports/queries";
import { queryClient } from "@/query-client";
import { Route as ImportRoute } from "@/routes/_authed/settings/imports.$importId";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());

const originalFetch = globalThis.fetch;

afterAll(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const IMPORT_PATH =
  "/api/v2/organizations/default/assistant-imports/aim_refused";

const SEVERAL_PEOPLE =
  "This export holds your whole organization's chats. To bring each member's chats to their own account, an admin connects Claude Enterprise under Admin, Enterprise history.";

const READY = {
  id: "aim_refused",
  status: "ready",
  source: "claude",
  sourceName: "Claude",
  fileName: "claude-org.zip",
  sizeBytes: 739,
  partBytes: 33554432,
  partCount: 1,
  maxFileBytes: 10737418240,
  receivedParts: [1],
  createdAt: "2026-12-10T03:52:02.130Z",
};

test("an import refused when it started waits as not started, unpolled, and Start says why", async () => {
  const reads: string[] = [];
  const starts: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1");
      const method = init?.method ?? "GET";
      if (url.pathname === IMPORT_PATH && method === "GET") {
        reads.push(url.pathname);
        return Response.json(READY);
      }
      if (url.pathname === `${IMPORT_PATH}/start` && method === "POST") {
        starts.push(url.pathname);
        return new Response(
          JSON.stringify({
            type: "https://open.bot/errors/assistant-import-several-people",
            title: "This export holds more than one person's chats.",
            status: 422,
            detail: SEVERAL_PEOPLE,
            code: "ASSISTANT_IMPORT_SEVERAL_PEOPLE",
            category: "validation",
            retryable: false,
            requestId: "req_test",
            traceId: "trace_test",
          }),
          {
            status: 422,
            headers: { "content-type": "application/problem+json" },
          },
        );
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );

  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: ["/settings/imports/aim_refused"],
    }),
    routeTree: root.addChildren([
      ImportRoute.update({
        id: "/settings/imports/$importId",
        path: "/settings/imports/$importId",
        getParentRoute: () => root,
      } as never),
      createRoute({
        getParentRoute: () => root,
        path: "/settings/import",
        component: () => null,
      }),
    ]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );

  await waitFor(() =>
    expect(
      view.container.querySelector("[data-slot=import-not-started]"),
    ).not.toBeNull(),
  );
  expect(
    view.container.querySelector("[data-slot=import-progress]"),
  ).toBeNull();

  const readsBefore = reads.length;
  await Bun.sleep(RUNNING_POLL_MS * 2 + 500);
  expect(reads.length).toBe(readsBefore);

  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "Start" }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(SEVERAL_PEOPLE);
  expect(starts).toHaveLength(1);
}, 20_000);
