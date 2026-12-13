import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { agentKeys } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { Route as AuditRoute } from "@/routes/_authed/admin/audit";
import {
  AUDIT_EXPORT_PATH,
  AUDIT_PATH,
  auditExport,
  auditPage,
} from "./audit-api";
import { settleReactWork } from "./settle-react-work";

/*
 * REPORTED ON OPENBOT CLOUD (Desktop 1.2.14, Admin > Activity): a search for a word nothing held said
 * "0 of the newest 50 events" and "No matches", and Export CSV downloaded 1,226 rows, none of them
 * holding the word. The box narrowed only the rows the page had loaded, and the export never heard of
 * it. Where the server searches the trail (`auditSearch`), the page now asks it for the search in
 * both the table's query and the export, so the two agree.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());

const originalFetch = globalThis.fetch;

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function row(n: number, page: string) {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    actorUserId: null,
    initiatorKind: "person",
    initiatorId: null,
    eventType: "computer.action_allowed",
    targetType: "computer",
    targetId: "research-assistant",
    payload: {
      bot: "research-assistant",
      action: "computer_navigate",
      page,
    },
    createdAt: new Date(
      Date.UTC(2026, 11, 8, 12, 0) - n * 60_000,
    ).toISOString(),
  };
}

const LOADED = [
  row(1, "https://news.example/"),
  row(2, "https://docs.example/"),
];

/** The Activity page over a server that does, or doesn't, search the trail itself. */
async function activity(auditSearch: boolean | undefined) {
  const listed: URL[] = [];
  const exported: URL[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://127.0.0.1");
      if (url.pathname === AUDIT_PATH) {
        listed.push(url);
        // A server that searches answers only what holds the search; this one holds nothing.
        return auditPage(url.searchParams.has("search") ? [] : LOADED);
      }
      if (url.pathname === AUDIT_EXPORT_PATH) {
        exported.push(url);
        return auditExport("id\n");
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  URL.createObjectURL = () => "blob:audit";
  URL.revokeObjectURL = () => {};
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    ...(auditSearch === undefined ? {} : { auditSearch }),
  });
  queryClient.setQueryData(agentKeys.list(false), [
    { id: "research-assistant", name: "Research Assistant" },
  ]);
  queryClient.setQueryData(agentKeys.list(true), []);
  const Page = AuditRoute.options.component as ComponentType;
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <Page /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(
      view.container.querySelectorAll("tbody tr[data-outcome]").length,
    ).toBe(2),
  );
  return { view, listed, exported };
}

const count = (view: Awaited<ReturnType<typeof activity>>["view"]) =>
  view.container.querySelector("[data-audit-count]")?.textContent;

test("where the server searches, the table and Export CSV ask it the same search", async () => {
  const { view, listed, exported } = await activity(true);

  await userEvent
    .setup({ document })
    .type(
      view.getByRole("searchbox", { name: "Search events" }),
      "  nothing-holds-this ",
    );

  // The table asks the server, once typing pauses, and shows what it answered: nothing.
  await waitFor(() =>
    expect(listed.at(-1)?.searchParams.get("search")).toBe(
      "nothing-holds-this",
    ),
  );
  await waitFor(() =>
    expect(
      view.container.querySelectorAll("tbody tr[data-outcome]").length,
    ).toBe(0),
  );
  expect(count(view)).toBe("0 events");
  expect(view.getByText("No matches")).toBeDefined();

  // The file is asked for with the same search and the same view.
  fireEvent.click(view.getByRole("button", { name: "Export CSV" }));
  await waitFor(() => expect(exported).toHaveLength(1));
  expect(exported[0]?.searchParams.get("search")).toBe("nothing-holds-this");
  const { search: _list, ...listFilters } = Object.fromEntries(
    listed.at(-1)?.searchParams ?? [],
  );
  const { search: _file, ...fileFilters } = Object.fromEntries(
    exported[0]?.searchParams ?? [],
  );
  expect(fileFilters).toEqual(listFilters);
});

test("a server older than search is asked nothing new, and the box narrows the rows loaded", async () => {
  const { view, listed, exported } = await activity(undefined);

  await userEvent
    .setup({ document })
    .type(view.getByRole("searchbox", { name: "Search events" }), "news");
  await waitFor(() =>
    expect(
      view.container.querySelectorAll("tbody tr[data-outcome]").length,
    ).toBe(1),
  );
  expect(count(view)).toBe("1 of 2 events");

  fireEvent.click(view.getByRole("button", { name: "Export CSV" }));
  await waitFor(() => expect(exported).toHaveLength(1));
  // An older server ignores search, so the page never sends it.
  expect(exported[0]?.searchParams.has("search")).toBe(false);
  expect(listed.every((url) => !url.searchParams.has("search"))).toBe(true);
});
