/**
 * Report a bug in the new design says the page the person was on, wherever they chose it.
 *
 * Today's account menu sends the page under it (report-bug-menu.test.tsx). The new design moved
 * Report a bug into Settings, Help, and every report from there said it happened in Help
 * (`/settings/help`), which told the OpenBot team nothing. It had no entry in the search either, the
 * one menu that opens over any page. Now Help sends the page of the app before Settings, its Cancel
 * and a sent report go back to Help, and the search offers Report a bug from the page under it.
 *
 * The Help page, the report's screen and its search rule, and the search menu are the app's own; the
 * server is a stand-in `fetch` that takes the report as api/openapi/bug-reports.yaml says.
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
  Link,
  Outlet,
  RouterProvider,
  useSearch,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ReportBugPage } from "@/components/bug-reports/report-bug-page";
import {
  CommandMenu,
  openCommandMenu,
} from "@/components/navigation/command-menu";
import { Toaster } from "@/components/ui/toast";
import type { BugReport } from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { forgetRecentFailures } from "@/lib/bug-reports/recent-failures";
import { deploymentKeys } from "@/lib/deployment/queries";
import { followHistory } from "@/lib/history-trail";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { Route as ReportRoute } from "@/routes/_authed/_app/report-a-bug";
import { Route as HelpRoute } from "@/routes/_authed/settings/help";
import { settleReactWork } from "./settle-react-work";

const ORGANIZATION = "Kd8fJ2pQ".repeat(4);
const REPORTS = `/api/v2/organizations/${ORGANIZATION}/bug-reports`;

const SENT: BugReport = {
  id: "0b6f3c1e-7d2a-4f5b-9c8e-1a2b3c4d5e6f",
  number: 13,
  status: "received",
  createdAt: "2026-12-08T10:30:00.000Z",
  updatedAt: "2026-12-08T10:30:00.000Z",
  whatHappened: "The list of routines is empty.",
  expected: "",
  pageUrl: "/channel/abc",
  attachments: [],
  reporter: { id: "person_1", name: "Maya Chen", email: "maya@example.com" },
  sentTo: "copilotkit",
  issue: "FOR-123",
};

const originalFetch = globalThis.fetch;
let sent: FormData[] = [];
let unfollow = () => {};

beforeAll(() => GlobalRegistrator.register({ url: "https://my.open.bot/" }));
beforeEach(() => {
  sent = [];
  forgetRecentFailures();
  setCurrentOrganization(ORGANIZATION);
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), location.href);
      if (url.pathname === REPORTS && init?.method === "POST") {
        sent.push(init.body as FormData);
        return Response.json(SENT, { status: 201 });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  unfollow();
  unfollow = () => {};
  sessionStorage.clear();
  globalThis.fetch = originalFetch;
  setCurrentOrganization(undefined);
  await settleReactWork();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function draw(at: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // The new design, whose search opens over any page.
  queryClient.setQueryData(deploymentKeys.redesign(ORGANIZATION), true);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    bugReports: true,
  });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "person_1",
    role: "member",
    email: "maya@example.com",
  });
  const root = createRootRoute({
    component: () => (
      <>
        <CommandMenu />
        <Outlet />
      </>
    ),
  });
  const route = (path: string, component: () => React.ReactNode) =>
    createRoute({ path, getParentRoute: () => root, component });
  const HelpPage = HelpRoute.options.component as () => React.ReactNode;
  const router = createRouter({
    routeTree: root.addChildren([
      // A conversation, with the way into Settings, Help.
      route("/channel/abc", () => <Link to="/settings/help">Help</Link>),
      route("/settings/help", () => <HelpPage />),
      // The report's screen, reading its address by the app's own rule.
      createRoute({
        path: "/report-a-bug",
        getParentRoute: () => root,
        validateSearch: ReportRoute.options.validateSearch,
        component: () => {
          const { from, at, back } = useSearch({ strict: false }) as {
            from?: string;
            at?: string;
            back?: string;
          };
          return <ReportBugPage at={at} back={back} from={from} />;
        },
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  // The app's own record of where the person has been, as `router.tsx` starts it.
  unfollow = followHistory(router as never);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Toaster>
        <RouterProvider router={router as never} />
      </Toaster>
    </QueryClientProvider>,
  );
  return { view, router, user: userEvent.setup({ document }) };
}

test("from Settings, Help, a report says the page the person was on before Settings, and goes back to Help once sent", async () => {
  const { view, router, user } = draw("/channel/abc");
  await user.click(await view.findByRole("link", { name: "Help" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/settings/help"),
  );

  await user.click(await view.findByRole("link", { name: /Report a bug/ }));
  expect(
    await view.findByRole("heading", { name: "Report a bug" }),
  ).toBeTruthy();
  expect(router.state.location.search).toMatchObject({
    from: "/channel/abc",
    back: "/settings/help",
  });

  await user.type(
    view.getByLabelText("What went wrong"),
    "The list of routines is empty.",
  );
  await user.click(view.getByRole("button", { name: "Send report" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.get("pageUrl")).toBe("/channel/abc");
  // Sent, the person is back in Help, where they chose it.
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/settings/help"),
  );
});

test("Help opened from a link, with no page of the app before it, names no page, and Cancel goes back to Help", async () => {
  const { view, router, user } = draw("/settings/help");
  await user.click(await view.findByRole("link", { name: /Report a bug/ }));
  expect(
    await view.findByRole("heading", { name: "Report a bug" }),
  ).toBeTruthy();
  expect(router.state.location.search).toEqual({ back: "/settings/help" });
  await user.click(view.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/settings/help"),
  );
});

test("the search offers Report a bug over any page, and the report says that page", async () => {
  const { view, router, user } = draw("/channel/abc");
  await import("@/components/navigation/search-menu");
  await act(async () => {
    openCommandMenu();
  });
  const search = await within(document.body).findByRole("dialog", {
    name: "Search",
  });
  await user.type(
    within(search).getByRole("combobox", { name: "Search OpenBot" }),
    "report a bug",
  );
  await user.click(
    await within(search).findByRole("option", { name: /Report a bug/ }),
  );
  expect(
    await view.findByRole("heading", { name: "Report a bug" }),
  ).toBeTruthy();
  expect(router.state.location.search).toEqual({ from: "/channel/abc" });
});
