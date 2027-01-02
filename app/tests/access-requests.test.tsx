import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { AccessRequestsSection } from "@/components/plugins/access-requests";
import type { AppAccessRequest } from "@/lib/app-access/queries";
import { Route as PluginsIndexRoute } from "@/routes/_authed/admin/plugins/index";
import {
  APPS_SETTING_PATH,
  appsSettingResponse,
  DEPLOYMENT_PATH,
  deploymentResponse,
} from "./admin-settings-api";
import { answerAppsApi } from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessApprovalResponse,
  appAccessRequestBody,
  appAccessRequestPath,
  appAccessRequestResponse,
} from "./bot-grants-api";
import { real, routeTreeWith } from "./real-route-ids";
import { settleReactWork } from "./settle-react-work";

/**
 * The administrator's side of an access request: the Requests section on an app's admin page and
 * at the top of the Plugins list, and the count on each row of that list.
 *
 * Approve and Dismiss go to the routes that do the work; a refusal from Approve — the step only an
 * administrator can take first, with the request left pending — is drawn under the request it is
 * about. Who asked is shown, because they asked; nobody's connection is.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const request = (
  overrides: Partial<AppAccessRequest> = {},
): AppAccessRequest => ({
  id: "req_1",
  appKey: "composio-gmail",
  appTitle: "Gmail",
  kind: "grant",
  status: "pending",
  note: null,
  urgent: false,
  agentId: "expenses",
  botName: "Expenses",
  requestedBy: "u_ada",
  requesterEmail: "ada@example.test",
  requesterName: "Ada",
  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  resolvedAt: null,
  resolvedBy: null,
  actions: [],
  ...overrides,
});

function serving(options: {
  requests: AppAccessRequest[];
  approve?: { status: number; body: unknown };
  /** How many requests the list answers on one page; every one on the first page unless given. */
  pageSize?: number;
  /** The organization's apps open, as they are by default. Locked down unless given here. */
  open?: boolean;
}) {
  const sent: string[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    sent.push(`${method} ${url}`);
    if (url === DEPLOYMENT_PATH) return deploymentResponse();
    if (url === APPS_SETTING_PATH) return appsSettingResponse(!options.open);
    if (method === "POST" && url.endsWith("/approve"))
      return options.approve
        ? Response.json(options.approve.body, {
            status: options.approve.status,
          })
        : appAccessApprovalResponse({
            request: request({ status: "approved" }),
          });
    if (method === "POST" && url.endsWith("/dismiss"))
      return appAccessRequestResponse(request({ status: "dismissed" }));
    if (url.startsWith(APP_ACCESS_REQUESTS_PATH)) {
      const query = new URL(url, "http://x").searchParams;
      const app = query.get("appId");
      const listed = app
        ? options.requests.filter((each) => each.appKey === app)
        : options.requests;
      // Pages of `pageSize`, the cursor saying where the next one starts.
      const start = Number(query.get("cursor") ?? 0);
      const size = options.pageSize ?? listed.length;
      const page = listed.slice(start, start + size);
      const next = start + size < listed.length ? String(start + size) : null;
      return Response.json({
        appAccessRequests: page.map(appAccessRequestBody),
        nextCursor: next,
      });
    }
    if (url === "/api/plugins/connections")
      return Response.json({ connections: [], redirectUri: null });
    const apps = answerAppsApi(input, init, {
      servers: [
        {
          id: "composio-gmail",
          title: "Gmail",
          summary: "Mail.",
          tools: [],
          lastError: null,
        },
        {
          id: "notion",
          title: "Notion",
          summary: "Docs.",
          tools: [],
          lastError: null,
        },
      ],
      composioConfigured: true,
      botsMayCallBack: true,
    });
    if (apps) return apps;
    return Response.json({});
  }) as unknown as typeof fetch;
  return sent;
}

/** Admin, Apps itself (the real page, at its own address), or a piece of it drawn at `/`. */
const APPS_PAGE = "apps page";

function draw(Page: (() => ReactNode) | typeof APPS_PAGE, at = "/") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRootRoute({ component: Outlet });
  const page =
    Page === APPS_PAGE
      ? real(PluginsIndexRoute, { take: ["validateSearch", "component"] })
      : createRoute({
          getParentRoute: () => root,
          path: "/",
          component: Page,
        });
  const app = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins/$key",
    component: () => null,
  });
  const composio = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins/composio",
    component: () => null,
  });
  const bot = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins/$key/bots/$agentId",
    component: () => null,
  });
  const router = createRouter({
    routeTree: routeTreeWith(root, [page, app, composio, bot]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  return Object.assign(
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    ),
    { client },
  );
}

test("lists who asked for what, for which Bot, and when — and nothing about anybody's connection", async () => {
  serving({
    requests: [
      request(),
      request({ id: "req_2", kind: "enable", appTitle: "Gmail" }),
      request({
        id: "req_3",
        kind: "connect_shared",
        requesterName: null,
      }),
    ],
  });
  const view = draw(() => <AccessRequestsSection app="composio-gmail" />);
  expect(await view.findByText("Give Gmail to Expenses")).toBeTruthy();
  expect(view.getByText("Turn on Gmail for Expenses")).toBeTruthy();
  expect(view.getByText("Connect the shared Gmail account")).toBeTruthy();
  expect(view.getAllByText(/Ada asked 5 minutes ago/)).toHaveLength(2);
  // No name on the request falls back to the address they asked from.
  expect(view.getByText(/ada@example\.test asked/)).toBeTruthy();
  expect(view.queryByText(/connected/i)).toBeNull();
});

test("a request from somebody who deleted their account says Deleted user asked", async () => {
  serving({
    requests: [
      request({
        requestedBy: "deleted-user:8f14e45fceea167a5a36dedd4bea2543",
        requesterName: null,
        requesterEmail: null,
      }),
    ],
  });
  const view = draw(() => <AccessRequestsSection app="composio-gmail" />);
  expect(
    await view.findByText(/Deleted user asked 5 minutes ago/),
  ).toBeTruthy();
  expect(view.queryByText(/Somebody/)).toBeNull();
});

test("approve does what was asked through the approve route", async () => {
  const sent = serving({ requests: [request()] });
  const view = draw(() => <AccessRequestsSection app="composio-gmail" />);
  fireEvent.click(await view.findByRole("button", { name: "Approve" }));
  await waitFor(() =>
    expect(sent).toContain(`POST ${appAccessRequestPath("req_1")}/approve`),
  );
});

test("an approval the server cannot complete says why, on the request, and leaves it there", async () => {
  serving({
    requests: [request({ kind: "connect_shared" })],
    approve: {
      status: 409,
      body: {
        error:
          "The shared Gmail account is not connected yet. Connect it on Gmail's page under Apps, then approve this request.",
      },
    },
  });
  const view = draw(() => <AccessRequestsSection app="composio-gmail" />);
  fireEvent.click(await view.findByRole("button", { name: "Approve" }));
  const row = within(
    (await view.findByRole("alert")).closest("[data-request]") as HTMLElement,
  );
  expect(row.getByRole("alert").textContent).toMatch(
    /^The shared Gmail account is not connected yet\./,
  );
  expect(row.getByRole("button", { name: "Approve" })).toBeTruthy();
});

test("while apps are locked down, a grant says approving gives the Bot read-only actions, and links to where the others are chosen", async () => {
  serving({ requests: [request()] });
  const view = draw(() => <AccessRequestsSection app="composio-gmail" />);
  const element = (await view.findByText("Give Gmail to Expenses")).closest(
    "[data-request]",
  ) as HTMLElement;
  const row = within(element);
  expect(element.textContent).toContain(
    "Approving gives Expenses only Gmail's read-only actions. Choose any others on the Bot's page under Gmail.",
  );
  const page = row.getByRole("link", {
    name: "the Bot's page under Gmail",
  });
  expect(page.getAttribute("href")).toBe(
    "/admin/plugins/composio-gmail/bots/expenses",
  );
});

/*
 * While apps are open, the default, the server's approve gives every action the app lists
 * (`ownersOnePress` on the server), so the row says so. It said "only read-only actions" in
 * both modes.
 */
test("while apps are open, a grant says approving gives the Bot every action, and links to where fewer are chosen", async () => {
  serving({ requests: [request()], open: true });
  const view = draw(() => <AccessRequestsSection app="composio-gmail" />);
  const element = (await view.findByText("Give Gmail to Expenses")).closest(
    "[data-request]",
  ) as HTMLElement;
  expect(element.textContent).toContain(
    "Approving gives Expenses every Gmail action. Choose fewer on the Bot's page under Gmail.",
  );
  expect(element.textContent).not.toContain("read-only");
  const page = within(element).getByRole("link", {
    name: "the Bot's page under Gmail",
  });
  expect(page.getAttribute("href")).toBe(
    "/admin/plugins/composio-gmail/bots/expenses",
  );
});

test("while apps are open, switching an app on for a Bot says it gives every action", async () => {
  serving({ requests: [request({ kind: "enable" })], open: true });
  const view = draw(() => <AccessRequestsSection app="composio-gmail" />);
  const element = (await view.findByText("Turn on Gmail for Expenses")).closest(
    "[data-request]",
  ) as HTMLElement;
  expect(element.textContent).toContain(
    "Approving gives Expenses every Gmail action. Choose fewer on the Bot's page under Gmail.",
  );
  expect(element.textContent).not.toContain("read-only");
});

test("while apps are open, a request for named actions still gives only those", async () => {
  serving({
    requests: [request({ actions: ["composio-gmail/GMAIL_SEND_EMAIL"] })],
    open: true,
  });
  const view = draw(() => <AccessRequestsSection app="composio-gmail" />);
  expect(
    await view.findByText(/Approving gives Expenses only GMAIL_SEND_EMAIL\./),
  ).toBeTruthy();
});

test("a request for actions a Bot needs names them, and Approve gives them with no body", async () => {
  const sent = serving({
    requests: [
      request({
        appKey: "composio-googlecalendar",
        appTitle: "Google Calendar",
        botName: "Calendar Bot",
        actions: [
          "composio-googlecalendar/GOOGLECALENDAR_PATCH_EVENT",
          "composio-googlecalendar/GOOGLECALENDAR_UPDATE_EVENT",
        ],
      }),
    ],
  });
  const view = draw(() => (
    <AccessRequestsSection app="composio-googlecalendar" />
  ));
  const element = (
    await view.findByText("Give Calendar Bot 2 more Google Calendar actions")
  ).closest("[data-request]") as HTMLElement;
  expect(element.textContent).toContain(
    "Approving gives Calendar Bot only GOOGLECALENDAR_PATCH_EVENT and GOOGLECALENDAR_UPDATE_EVENT. Choose any others on the Bot's page under Google Calendar.",
  );
  expect(element.textContent).not.toContain("read-only");
  const bodies: unknown[] = [];
  const answer = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") bodies.push(init.body);
    return answer(input, init);
  }) as typeof fetch;
  fireEvent.click(within(element).getByRole("button", { name: "Approve" }));
  await waitFor(() =>
    expect(sent).toContain(`POST ${appAccessRequestPath("req_1")}/approve`),
  );
  // The server gives the actions the request names.
  expect(bodies).toEqual([undefined]);
});

test("one action asked for reads in the singular", async () => {
  serving({
    requests: [
      request({
        actions: ["composio-gmail/GMAIL_SEND_EMAIL"],
      }),
    ],
  });
  const view = draw(() => <AccessRequestsSection app="composio-gmail" />);
  expect(
    await view.findByText("Give Expenses 1 more Gmail action"),
  ).toBeTruthy();
  expect(
    view.getByText(/Approving gives Expenses only GMAIL_SEND_EMAIL\./),
  ).toBeTruthy();
});

test("while apps are locked down, switching an app on for a Bot says the same, with no link to a page the app does not have yet", async () => {
  serving({ requests: [request({ kind: "enable" })] });
  const view = draw(() => <AccessRequestsSection app="composio-gmail" />);
  const row = within(
    (await view.findByText("Turn on Gmail for Expenses")).closest(
      "[data-request]",
    ) as HTMLElement,
  );
  expect(
    row.getByText(
      /Approving gives Expenses only Gmail's read-only actions\. Choose any others on the Bot's page under Gmail\./,
    ),
  ).toBeTruthy();
  expect(row.queryByRole("link")).toBeNull();
});

test("an app asked for from Connections, with no Bot, is added for everyone", async () => {
  serving({
    requests: [
      request({
        kind: "enable",
        agentId: null,
        botName: null,
        appKey: "slack",
        appTitle: "Slack",
      }),
    ],
  });
  const view = draw(() => <AccessRequestsSection />);
  const row = within(
    (await view.findByText("Add Slack for everyone")).closest(
      "[data-request]",
    ) as HTMLElement,
  );
  expect(row.queryByText(/a Bot/)).toBeNull();
  expect(row.queryByText(/read-only/)).toBeNull();
});

test("connecting the shared account says nothing about actions", async () => {
  serving({ requests: [request({ kind: "connect_shared" })] });
  const view = draw(() => <AccessRequestsSection app="composio-gmail" />);
  await view.findByText("Connect the shared Gmail account");
  expect(view.queryByText(/read-only/)).toBeNull();
});

test("an app with no read-only actions is refused on the row, which stays", async () => {
  serving({
    requests: [request()],
    approve: {
      status: 409,
      body: {
        error:
          "Gmail has no read-only actions to grant. Choose which actions Expenses may use on its page under Gmail.",
      },
    },
  });
  const view = draw(() => <AccessRequestsSection app="composio-gmail" />);
  fireEvent.click(await view.findByRole("button", { name: "Approve" }));
  expect((await view.findByRole("alert")).textContent).toMatch(
    /^Gmail has no read-only actions to grant\./,
  );
  expect(view.getByText("Give Gmail to Expenses")).toBeTruthy();
});

test("dismiss goes to the dismiss route", async () => {
  const sent = serving({ requests: [request()] });
  const view = draw(() => <AccessRequestsSection app="composio-gmail" />);
  fireEvent.click(await view.findByRole("button", { name: "Dismiss" }));
  await waitFor(() =>
    expect(sent).toContain(`POST ${appAccessRequestPath("req_1")}/dismiss`),
  );
});

test("nothing waiting draws no section at all", async () => {
  const sent = serving({ requests: [] });
  const view = draw(() => <AccessRequestsSection app="composio-gmail" />);
  await waitFor(() =>
    expect(sent).toContain(
      `GET ${APP_ACCESS_REQUESTS_PATH}?limit=100&appId=composio-gmail`,
    ),
  );
  await settleReactWork();
  expect(
    view.queryByRole("heading", { name: "Connector requests" }),
  ).toBeNull();
});

test("the Plugins list puts every request first and counts them on each app's row", async () => {
  serving({
    requests: [
      request(),
      request({ id: "req_2", kind: "enable" }),
      // An app with no row of its own: its request is still listed, at the top.
      request({
        id: "req_3",
        appKey: "composio-slack",
        appTitle: "Slack",
        kind: "enable",
      }),
    ],
  });
  const view = draw(APPS_PAGE, "/admin/plugins");
  expect(
    await view.findByRole("heading", { name: "Connector requests" }),
  ).toBeTruthy();
  expect(view.getByText("Turn on Slack for Expenses")).toBeTruthy();
  const gmail = within(await view.findByTestId("plugin-composio-gmail"));
  expect(gmail.getByText("2 requests")).toBeTruthy();
  const notion = within(view.getByTestId("plugin-notion"));
  expect(notion.queryByText(/request/)).toBeNull();
});

test("the inbox reads every page of waiting requests, and counts them all", async () => {
  serving({
    requests: [
      request(),
      request({ id: "req_2", kind: "enable" }),
      request({ id: "req_3", appKey: "notion", appTitle: "Notion" }),
    ],
    pageSize: 1,
  });
  const view = draw(APPS_PAGE, "/admin/plugins");
  expect(await view.findByText("Give Notion to Expenses")).toBeTruthy();
  const gmail = within(await view.findByTestId("plugin-composio-gmail"));
  expect(gmail.getByText("2 requests")).toBeTruthy();
});

/*
 * Every notice about a request links to Admin, Apps with `?request=`: the push, the email, Slack,
 * Teams and OpenBot's own. The link lands on that request's row, marked and focused, so the admin
 * answers the one they were told about. One that is no longer waiting says so, in one line.
 */
test("a notice's link opens Apps at its request: scrolled to, marked and focused", async () => {
  const scrolled: string[] = [];
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this.getAttribute("data-request") ?? "");
  };
  try {
    serving({
      requests: [
        request(),
        request({ id: "req_2", appKey: "notion", appTitle: "Notion" }),
      ],
    });
    const view = draw(APPS_PAGE, "/admin/plugins?request=req_2");
    const row = (await view.findByText("Give Notion to Expenses")).closest(
      "[data-request]",
    ) as HTMLElement;
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(row.hasAttribute("data-marked")).toBe(true);
    expect(scrolled).toEqual(["req_2"]);
    // Only that one: the other request reads as every row does.
    const other = view
      .getByText("Give Gmail to Expenses")
      .closest("[data-request]") as HTMLElement;
    expect(other.hasAttribute("data-marked")).toBe(false);
    expect(view.queryByRole("status")).toBeNull();
  } finally {
    HTMLElement.prototype.scrollIntoView = scroll;
  }
});

test("a notice's link to a request no longer waiting says so, above whatever is", async () => {
  serving({ requests: [request()] });
  const view = draw(APPS_PAGE, "/admin/plugins?request=req_gone");
  expect((await view.findByRole("status")).textContent).toBe(
    "That request isn't waiting anymore. It was approved, dismissed, or closed.",
  );
  expect(view.getByText("Give Gmail to Expenses")).toBeTruthy();
});

test("with nothing waiting at all, the link still says its request isn't", async () => {
  serving({ requests: [] });
  const view = draw(APPS_PAGE, "/admin/plugins?request=req_1");
  expect((await view.findByRole("status")).textContent).toBe(
    "That request isn't waiting anymore. It was approved, dismissed, or closed.",
  );
  expect(
    view.queryByRole("heading", { name: "Connector requests" }),
  ).toBeNull();
});

test("a request answered here, after its link opened it, is not then called gone", async () => {
  serving({ requests: [request()] });
  const view = draw(APPS_PAGE, "/admin/plugins?request=req_1");
  await view.findByText("Give Gmail to Expenses");
  // Answered here: the list reads again and is empty.
  serving({ requests: [] });
  await view.client.invalidateQueries();
  await waitFor(() =>
    expect(view.queryByText("Give Gmail to Expenses")).toBeNull(),
  );
  expect(view.queryByRole("status")).toBeNull();
});
