import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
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
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AddServerPage } from "@/components/connections/add-server-page";
import { PluginPage } from "@/components/manage/plugin-page";
import { agentKeys } from "@/lib/agents/queries";
import { ReplaceAppBody } from "@/lib/api/generated/apps/apps.zod";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import {
  APPS_PATH,
  answerAppsApi,
  appBody,
  type TodayServer,
} from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { connectionPage, connectionsCall } from "./connections-api";
import { settleReactWork } from "./settle-react-work";

/*
 * AN ADMIN MARKS A SERVER REACHED AS THE PERSON ASKING, through the app OpenBot is part of, without
 * the API: on Add custom MCP, and on the page of a server already added by its address. Each sends
 * replaceApp with hostToken, and stopping sends hostToken null. Neither is offered where the
 * deployment can't (getDeployment's hostTokenApps). The server is faked at the fetch boundary in the
 * API's own shapes, and every body is checked against the spec's schema.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const ENDPOINT = "https://auth.example.com/oauth/token";

/** Wiki, added by its address, reached on a shared key. */
const wiki: TodayServer = {
  id: "wiki",
  title: "Wiki",
  vendor: "wiki.example.com",
  url: "https://wiki.example.com/mcp",
  summary: "",
  docsUrl: "",
  provenance: "custom",
  hasCredential: true,
  toolsRefreshedAt: null,
  lastError: null,
  addedBy: "admin@example.com",
  dynamicClient: false,
  signIn: false,
  authScheme: null,
  tools: [],
  withdrawn: [],
  accountMode: null,
  sharedVendorConnected: false,
  ownerGrants: "any",
  ownerGrantsChosen: null,
};

let servers: TodayServer[] = [];
/** Each replaceApp, as its app id and body. */
const replaced: { id: string; body: Record<string, unknown> }[] = [];
const created: unknown[] = [];

const originalFetch = global.fetch;
beforeEach(() => {
  servers = [wiki];
  replaced.length = 0;
  created.length = 0;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://openbot.invalid").pathname;
      const method = (init?.method ?? "GET").toUpperCase();
      if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
      if (path === APP_ACCESS_REQUESTS_PATH)
        return appAccessRequestsResponse([]);
      if (method === "POST" && path === APPS_PATH) {
        created.push(JSON.parse(String(init?.body)));
        return Response.json({ error: "not expected" }, { status: 500 });
      }
      if (method === "PUT" && path.startsWith(`${APPS_PATH}/`)) {
        const id = decodeURIComponent(path.slice(APPS_PATH.length + 1));
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        replaced.push({ id, body });
        const hostToken = body.hostToken as {
          tokenEndpoint: string;
          scope?: string;
        } | null;
        const app: TodayServer = {
          ...(servers.find((server) => server.id === id) ?? wiki),
          id,
          title: String(body.title),
          url: String(body.url),
          hasCredential: false,
          hostTokenEndpoint: hostToken?.tokenEndpoint ?? null,
          hostTokenScope: hostToken?.scope ?? null,
        };
        servers = [...servers.filter((server) => server.id !== id), app];
        return Response.json(appBody(app));
      }
      const call = connectionsCall(input, init);
      if (call?.operation === "list") return connectionPage([]);
      const apps = answerAppsApi(input, init, { servers });
      if (apps) return apps;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

function capabilities(hostTokenApps: boolean) {
  return {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team" as const,
    hostTokenApps,
  };
}

const ADMIN = {
  id: "usr_admin",
  email: "admin@example.com",
  name: "admin",
  role: "admin",
} as never;

function drawAppPage(hostTokenApps: boolean) {
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queries.setQueryData(
    deploymentKeys.capabilities(),
    capabilities(hostTokenApps),
  );
  queries.setQueryData(authKeys.currentUser(), ADMIN);
  queries.setQueryData(agentKeys.list(false), []);
  queries.setQueryData(agentKeys.list(true), []);
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <PluginPage pluginKey="wiki" />,
    }),
  });
  const view = render(
    <QueryClientProvider client={queries}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, user: userEvent.setup({ document }) };
}

function drawAddServer(hostTokenApps: boolean) {
  queryClient.clear();
  queryClient.setQueryData(
    deploymentKeys.capabilities(),
    capabilities(hostTokenApps),
  );
  queryClient.setQueryData(authKeys.currentUser(), ADMIN);
  const root = createRootRoute({ component: Outlet });
  const form = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins/new",
    component: () => <AddServerPage from="admin" />,
  });
  const list = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins",
    component: () => <p data-testid="apps-list">Apps</p>,
  });
  const history = createMemoryHistory({
    initialEntries: ["/admin/plugins/new"],
  });
  const router = createRouter({
    routeTree: root.addChildren([form, list]),
    history,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, history, user: userEvent.setup({ document }) };
}

describe("an app's page: reach a server added by its address as the person asking", () => {
  test("marking it sends replaceApp with the token endpoint and no key, and the row then shows it", async () => {
    const { view, user } = drawAppPage(true);
    const offer = await view.findByRole("button", {
      name: /Reach as the person asking/,
    });
    await user.click(offer);
    const dialog = await view.findByRole("dialog");
    // The saved key goes, and the dialog says so before Save.
    expect(dialog.textContent).toContain("is removed when you save");
    await user.type(within(dialog).getByLabelText("Token endpoint"), ENDPOINT);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(replaced).toEqual([
        {
          id: "wiki",
          body: {
            title: "Wiki",
            url: "https://wiki.example.com/mcp",
            hostToken: { tokenEndpoint: ENDPOINT },
          },
        },
      ]),
    );
    expect(ReplaceAppBody.safeParse(replaced[0]?.body).success).toBe(true);
    // Reached as the person now: the endpoint's host names it, and the offer is gone.
    await view.findByText("auth.example.com");
    expect(
      view.queryByRole("button", { name: /Reach as the person asking/ }),
    ).toBeNull();
  });

  test("stopping sends hostToken null", async () => {
    servers = [
      {
        ...wiki,
        hasCredential: false,
        hostTokenEndpoint: ENDPOINT,
        hostTokenScope: "mcp",
      },
    ];
    const { view, user } = drawAppPage(true);
    await user.click(
      await view.findByRole("button", { name: /How this is reached/ }),
    );
    const dialog = await view.findByRole("dialog");
    expect(
      (within(dialog).getByLabelText("Token endpoint") as HTMLInputElement)
        .value,
    ).toBe(ENDPOINT);
    expect(
      (within(dialog).getByLabelText("Scope") as HTMLInputElement).value,
    ).toBe("mcp");
    await user.click(
      within(dialog).getByRole("button", {
        name: "Stop reaching as the person",
      }),
    );
    await waitFor(() =>
      expect(replaced).toEqual([
        {
          id: "wiki",
          body: {
            title: "Wiki",
            url: "https://wiki.example.com/mcp",
            hostToken: null,
          },
        },
      ]),
    );
    expect(ReplaceAppBody.safeParse(replaced[0]?.body).success).toBe(true);
  });

  test("where the deployment can't, nothing is offered", async () => {
    const { view } = drawAppPage(false);
    await view.findByText("Access token");
    await settleReactWork();
    expect(
      view.queryByRole("button", { name: /Reach as the person asking/ }),
    ).toBeNull();
  });
});

describe("Add custom MCP: a server reached as the person asking", () => {
  test("a token endpoint adds it with replaceApp at an id no app has, and asks for no key", async () => {
    servers = [{ ...wiki, id: "orders", title: "Orders" }];
    const { view, history, user } = drawAddServer(true);
    const name = await view.findByLabelText("Name");
    await settleReactWork();
    await user.type(name, "Orders");
    await user.type(
      view.getByLabelText("Server address"),
      "https://orders.example.com/mcp",
    );
    expect(view.queryByLabelText(/^Key/)).not.toBeNull();
    await user.type(view.getByLabelText(/^Token endpoint/), ENDPOINT);
    // The person's token is the key: no key field once there is an endpoint.
    await waitFor(() => expect(view.queryByLabelText(/^Key/)).toBeNull());
    await user.click(view.getByRole("button", { name: "Add custom MCP" }));
    await waitFor(() =>
      expect(replaced).toEqual([
        {
          id: "orders-2",
          body: {
            title: "Orders",
            url: "https://orders.example.com/mcp",
            hostToken: { tokenEndpoint: ENDPOINT },
          },
        },
      ]),
    );
    expect(ReplaceAppBody.safeParse(replaced[0]?.body).success).toBe(true);
    expect(created).toEqual([]);
    await waitFor(() =>
      expect(history.location.pathname).toBe("/admin/plugins"),
    );
  });

  test("where the deployment can't, there is no token endpoint to give", async () => {
    const { view } = drawAddServer(false);
    await view.findByLabelText("Name");
    await settleReactWork();
    expect(view.queryByLabelText(/^Token endpoint/)).toBeNull();
  });
});
