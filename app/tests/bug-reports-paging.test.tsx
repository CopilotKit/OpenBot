/**
 * Admin's Bug reports, and a person's own, a page at a time.
 *
 * The list read every report before it showed one. Now it shows the newest page at once, and Show
 * more reads the next while the server says there is one. Admin's list has a search that asks the
 * server, so a report far past the first page is found; a person's own list has no search.
 *
 * The screen, the client and the router are the app's own; the server is a stand-in `fetch` at the
 * API's addresses that pages the reports as the API does (50 a page by default, newest first, a
 * cursor bound to its search, nextCursor null at the end).
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ReportListPage } from "@/components/bug-reports/report-list-page";
import type { BugReport } from "@/lib/api/generated/model";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { settleReactWork } from "./settle-react-work";

const ORGANIZATION = "Kd8fJ2pQ".repeat(4);
const REPORTS_PATH = `/api/v2/organizations/${ORGANIZATION}/bug-reports`;
const originalFetch = globalThis.fetch;

/** 120 reports, newest first; #7 is far down the list. */
const REPORTS: BugReport[] = Array.from({ length: 120 }, (_, index) => {
  const number = 120 - index;
  return {
    id: `bug_${number}`,
    number,
    status: "received",
    createdAt: "2026-12-02T10:30:00.000Z",
    updatedAt: "2026-12-02T10:30:00.000Z",
    whatHappened:
      number === 7
        ? "The Quarterly Forecast chart came up blank."
        : `Something went wrong, number ${number}.`,
    expected: null,
    pageUrl: null,
    attachments: [],
    reporter: { id: "person_1", name: "Maya Chen", email: "maya@example.com" },
  };
});

let listed: URL[] = [];

beforeAll(() => GlobalRegistrator.register({ url: "https://my.open.bot/" }));
beforeEach(() => {
  listed = [];
  setCurrentOrganization(ORGANIZATION);
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(String(input), location.href);
      if (url.pathname !== REPORTS_PATH)
        return Response.json({ detail: "Not here." }, { status: 404 });
      listed.push(url);
      const search = url.searchParams.get("search")?.trim().toLowerCase() ?? "";
      const matching = REPORTS.filter(
        (one) =>
          !search ||
          one.whatHappened.toLowerCase().includes(search) ||
          `#${one.number}` === search,
      );
      const cursor = url.searchParams.get("cursor");
      const from = cursor
        ? (JSON.parse(atob(cursor)) as { after: number; search: string })
        : { after: 0, search };
      if (from.search !== search)
        return Response.json(
          { detail: "That cursor belongs to a different list." },
          { status: 400 },
        );
      const page = matching.slice(from.after, from.after + 50);
      const next = from.after + 50;
      return Response.json({
        bugReports: page,
        nextCursor:
          next < matching.length
            ? btoa(JSON.stringify({ after: next, search }))
            : null,
      });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  setCurrentOrganization(undefined);
  await settleReactWork();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function draw(at: "/bug-reports" | "/admin/bug-reports") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRootRoute();
  const route = (path: string, component: () => React.ReactNode) =>
    createRoute({ path, getParentRoute: () => root, component });
  const router = createRouter({
    routeTree: root.addChildren([
      route("/bug-reports", () => <ReportListPage scope="mine" />),
      route("/bug-reports/$reportId", () => null),
      route("/admin/bug-reports", () => (
        <ReportListPage scope="organization" />
      )),
      route("/admin/bug-reports/$reportId", () => null),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, user: userEvent.setup({ document }) };
}

const shown = (view: ReturnType<typeof render>) =>
  view.getAllByRole("link").filter((link) => link.textContent?.includes("#"))
    .length;

test("Admin's Bug reports shows the newest page, and Show more reads the next until there are no more", async () => {
  const { view, user } = draw("/admin/bug-reports");

  expect(
    await view.findByText("Something went wrong, number 120."),
  ).toBeTruthy();
  expect(shown(view)).toBe(50);
  expect(listed.map((url) => url.search)).toEqual(["?scope=organization"]);

  await user.click(view.getByRole("button", { name: "Show more" }));
  await waitFor(() => expect(shown(view)).toBe(100));
  await user.click(view.getByRole("button", { name: "Show more" }));
  await waitFor(() => expect(shown(view)).toBe(120));
  // Newest first, to the oldest.
  expect(view.getByText("Something went wrong, number 1.")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Show more" })).toBeNull();
});

test("Admin's search asks the server, so a report far past the first page is found", async () => {
  const { view, user } = draw("/admin/bug-reports");

  const box = await view.findByRole("textbox", { name: "Search bug reports" });
  expect(
    view.queryByText("The Quarterly Forecast chart came up blank."),
  ).toBeNull();
  await user.type(box, "forecast");
  expect(
    await view.findByText("The Quarterly Forecast chart came up blank."),
  ).toBeTruthy();
  await waitFor(() => expect(shown(view)).toBe(1));
  expect(listed.at(-1)?.searchParams.get("search")).toBe("forecast");
  expect(listed.filter((url) => url.searchParams.has("search")).length).toBe(1);
});

test("Admin's search that finds nothing says so", async () => {
  const { view, user } = draw("/admin/bug-reports");

  const box = await view.findByRole("textbox", { name: "Search bug reports" });
  await user.type(box, "nothing like this");
  expect(await view.findByText("No matches")).toBeTruthy();
  expect(
    view.getByText(
      'No bug report matches "nothing like this". Clear the search to see them all.',
    ),
  ).toBeTruthy();
});

test("a person's own list pages the same way, with no search", async () => {
  const { view, user } = draw("/bug-reports");

  expect(
    await view.findByText("Something went wrong, number 120."),
  ).toBeTruthy();
  expect(shown(view)).toBe(50);
  expect(
    view.queryByRole("textbox", { name: "Search bug reports" }),
  ).toBeNull();
  await user.click(view.getByRole("button", { name: "Show more" }));
  await waitFor(() => expect(shown(view)).toBe(100));
  expect(listed.map((url) => url.search)).toEqual([
    "",
    `?cursor=${btoa(JSON.stringify({ after: 50, search: "" }))}`,
  ]);
});
