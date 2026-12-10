import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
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
afterEach(() => cleanup());

const originalFetch = globalThis.fetch;

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const IMPORT_PATH = "/api/v2/organizations/default/assistant-imports";

const SEVERAL_PEOPLE =
  "This export holds your whole organization's chats. To bring each member's chats to their own account, an admin connects Claude Enterprise under Admin, Enterprise history.";

const readyImport = (id: string) => ({
  id,
  status: "ready",
  source: "claude",
  sourceName: "Claude",
  fileName: "claude-export.zip",
  sizeBytes: 739,
  partBytes: 33554432,
  partCount: 1,
  maxFileBytes: 10737418240,
  receivedParts: [1],
  createdAt: "2026-12-10T03:52:02.130Z",
});

const refusal = () =>
  new Response(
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

function serving(id: string, start: () => Response) {
  const held = { one: readyImport(id) as Record<string, unknown> };
  const reads: string[] = [];
  const starts: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1");
      const method = init?.method ?? "GET";
      if (url.pathname === `${IMPORT_PATH}/${id}` && method === "GET") {
        reads.push(url.pathname);
        return Response.json(held.one);
      }
      if (url.pathname === `${IMPORT_PATH}/${id}/start` && method === "POST") {
        starts.push(url.pathname);
        return start();
      }
      if (url.pathname === IMPORT_PATH && method === "GET")
        return Response.json({ items: [held.one], nextCursor: null });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  return { held, reads, starts };
}

function importPage(id: string) {
  const root = createRootRoute();
  const authed = createRoute({ getParentRoute: () => root, id: "_authed" });
  const settings = createRoute({
    getParentRoute: () => authed,
    path: "settings",
  });
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: [`/settings/imports/${id}`],
    }),
    routeTree: root.addChildren([
      authed.addChildren([
        settings.addChildren([
          createRoute({
            getParentRoute: () => settings,
            path: "imports/$importId",
            component: ImportRoute.options.component,
          }),
          createRoute({
            getParentRoute: () => settings,
            path: "import",
            component: () => null,
          }),
        ]),
      ]),
    ]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const notStarted = (view: ReturnType<typeof importPage>) =>
  view.container.querySelector("[data-slot=import-not-started]");

test("an import refused when it started waits as not started, unpolled, and Start says why", async () => {
  const { reads, starts } = serving("aim_refused", refusal);
  const view = importPage("aim_refused");

  await waitFor(() => expect(notStarted(view)).not.toBeNull());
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

test("an import whose start never arrived starts from Start and is followed until it is in", async () => {
  const { held, starts } = serving("aim_unstarted", () => {
    held.one = { ...held.one, status: "importing" };
    return Response.json(held.one, { status: 202 });
  });
  const view = importPage("aim_unstarted");

  await waitFor(() => expect(notStarted(view)).not.toBeNull());
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "Start" }));
  await waitFor(() =>
    expect(
      view.container.querySelector("[data-slot=import-progress]"),
    ).not.toBeNull(),
  );
  expect(notStarted(view)).toBeNull();
  expect(starts).toHaveLength(1);
}, 20_000);
