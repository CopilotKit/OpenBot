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
  useParams,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AddServerPage } from "@/components/connections/add-server-page";
import { HostTokenPage } from "@/components/manage/host-token-page";
import { PluginPage } from "@/components/manage/plugin-page";
import { agentKeys } from "@/lib/agents/queries";
import { ReplaceAppBody } from "@/lib/api/generated/apps/apps.zod";
import type { UpdateAppRequest } from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import {
  APPS_PATH,
  answerAppsApi,
  appBody,
  type TodayCatalogueItem,
  type TodayServer,
  updateAppBody,
} from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { connectionPage, connectionsCall } from "./connections-api";
import { settleReactWork } from "./settle-react-work";

/*
 * AN ADMIN MARKS A SERVER REACHED AS THE PERSON ASKING, through the app OpenBot is part of, without
 * the API: on Add custom MCP, and on the screen behind a server's page (Reach as the person asking).
 * Each sends replaceApp with hostToken, and stopping sends hostToken null. A server with an access
 * token of its own is told how to get there and offered nothing, since replaceApp keeps that key and
 * refuses hostToken beside it. Nothing is offered where the deployment can't (hostTokenApps).
 *
 * The server is faked at the fetch boundary in the API's own shapes and with replaceApp's own rules
 * (putAtAddress): a key it has is kept when none is sent, and hostToken beside a key is refused.
 * Every body is checked against the spec's schema.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const ENDPOINT = "https://auth.example.com/oauth/token";

/** A wiki, added by its address, that needs no key. */
const wiki: TodayServer = {
  id: "wiki",
  title: "Wiki",
  vendor: "wiki.example.com",
  url: "https://wiki.example.com/mcp",
  summary: "",
  docsUrl: "",
  provenance: "custom",
  hasCredential: false,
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

const LINEAR: TodayCatalogueItem = {
  key: "linear",
  title: "Linear",
  vendor: "Linear",
  summary: "Plan and track work.",
  auth: "user-oauth",
};

let servers: TodayServer[] = [];
/** Each replaceApp, as its app id and body. */
const replaced: { id: string; body: Record<string, unknown> }[] = [];
const created: unknown[] = [];
/** Each updateApp, as its app id and body. */
const patched: { id: string; body: UpdateAppRequest }[] = [];

function refusal(detail: string) {
  return new Response(
    JSON.stringify({
      type: "https://open.bot/errors/validation-error",
      title: detail,
      status: 400,
      detail,
      code: "VALIDATION_ERROR",
      category: "validation",
      retryable: false,
      requestId: "req_test",
      traceId: "trace_test",
    }),
    { status: 400, headers: { "content-type": "application/problem+json" } },
  );
}

const originalFetch = global.fetch;
beforeEach(() => {
  servers = [wiki];
  replaced.length = 0;
  created.length = 0;
  patched.length = 0;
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
        const standing = servers.find((server) => server.id === id);
        const hostToken = body.hostToken as {
          tokenEndpoint: string;
          scope?: string;
        } | null;
        // As putAtAddress: a key the server has is kept when none is sent…
        const hasCredential =
          Boolean(body.credentialId) || standing?.hasCredential === true;
        // …and hostToken beside a key is refused, as the server words it.
        if (hostToken && hasCredential)
          return refusal(
            `${id} holds a token of its own, so it can't also be reached as the person through the app OpenBot is part of. Remove it, which retires its token, and add it again with hostToken.`,
          );
        const app: TodayServer = {
          ...(standing ?? wiki),
          id,
          title: String(body.title),
          url: String(body.url),
          hasCredential,
          hostTokenEndpoint:
            hostToken === undefined
              ? (standing?.hostTokenEndpoint ?? null)
              : (hostToken?.tokenEndpoint ?? null),
          hostTokenScope:
            hostToken === undefined
              ? (standing?.hostTokenScope ?? null)
              : (hostToken?.scope ?? null),
          // As putAtAddress: who it is for is written with the add; absent, everyone's or as it was.
          visibility:
            (body.visibility as TodayServer["visibility"]) ??
            standing?.visibility ??
            "public",
        };
        servers = [...servers.filter((server) => server.id !== id), app];
        return Response.json(appBody(app));
      }
      // updateApp, as the server answers it: who a server added by its address is for.
      if (method === "PATCH" && path.startsWith(`${APPS_PATH}/`)) {
        const id = decodeURIComponent(path.slice(APPS_PATH.length + 1));
        const body = JSON.parse(String(init?.body)) as UpdateAppRequest;
        patched.push({ id, body });
        const standing = servers.find((server) => server.id === id);
        if (!standing) return Response.json({}, { status: 404 });
        return Response.json(updateAppBody(standing, body));
      }
      const call = connectionsCall(input, init);
      if (call?.operation === "list") return connectionPage([]);
      const apps = answerAppsApi(input, init, {
        servers,
        catalogue: [LINEAR],
      });
      if (apps) return apps;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

function capabilities(hostTokenApps: boolean, replaceAppVisibility = true) {
  return {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team" as const,
    hostTokenApps,
    replaceAppVisibility,
  };
}

const ADMIN = {
  id: "usr_admin",
  email: "admin@example.com",
  name: "admin",
  role: "admin",
} as never;

/** The `$key` of whichever route is drawn, read without the app's route tree. */
function useKeyParam(): string {
  return (useParams({ strict: false }) as { key?: string }).key ?? "";
}

/** An app's page under Admin, and its Reach as the person asking screen, at `start`. */
function drawAdmin(hostTokenApps: boolean, start = "/admin/plugins/wiki") {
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
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins/$key",
    component: function Page() {
      return <PluginPage pluginKey={useKeyParam()} />;
    },
  });
  const screen = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins/$key/host-token",
    component: function Screen() {
      return <HostTokenPage pluginKey={useKeyParam()} />;
    },
  });
  const history = createMemoryHistory({ initialEntries: [start] });
  const router = createRouter({
    routeTree: root.addChildren([page, screen]),
    history,
  });
  const view = render(
    <QueryClientProvider client={queries}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, history, user: userEvent.setup({ document }) };
}

function drawAddServer(hostTokenApps: boolean, replaceAppVisibility = true) {
  queryClient.clear();
  queryClient.setQueryData(
    deploymentKeys.capabilities(),
    capabilities(hostTokenApps, replaceAppVisibility),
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
  test("the row opens its own screen; Save sends replaceApp with the token endpoint and goes back to the app", async () => {
    const { view, history, user } = drawAdmin(true);
    const offer = await view.findByRole("link", {
      name: /Reach as the person asking/,
    });
    await user.click(offer);
    await waitFor(() =>
      expect(history.location.pathname).toBe("/admin/plugins/wiki/host-token"),
    );
    await user.type(await view.findByLabelText("Token endpoint"), ENDPOINT);
    await user.click(view.getByRole("button", { name: "Save" }));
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
    await waitFor(() =>
      expect(history.location.pathname).toBe("/admin/plugins/wiki"),
    );
    // Reached as the person now: the endpoint's host names it, and the offer is gone.
    await view.findByText("auth.example.com");
    expect(
      view.queryByRole("link", { name: /^Reach as the person asking/ }),
    ).toBeNull();
    expect(
      view.getByRole("link", { name: /How this is reached/ }),
    ).toBeTruthy();
  });

  test("stopping sends hostToken null, from the screen filled in with what the server has", async () => {
    servers = [{ ...wiki, hostTokenEndpoint: ENDPOINT, hostTokenScope: "mcp" }];
    const { view, history, user } = drawAdmin(
      true,
      "/admin/plugins/wiki/host-token",
    );
    expect(
      ((await view.findByLabelText("Token endpoint")) as HTMLInputElement)
        .value,
    ).toBe(ENDPOINT);
    expect((view.getByLabelText(/^Scope/) as HTMLInputElement).value).toBe(
      "mcp",
    );
    await user.click(view.getByRole("button", { name: "Stop" }));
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
    await waitFor(() =>
      expect(history.location.pathname).toBe("/admin/plugins/wiki"),
    );
  });

  test("a server with an access token is told to remove it and add it again, and offered nothing to press", async () => {
    servers = [{ ...wiki, hasCredential: true }];
    const { view } = drawAdmin(true);
    await view.findByText("Access token");
    await settleReactWork();
    // A row that says so, with nothing to press.
    expect(
      view.queryByRole("link", { name: /Reach as the person asking/ }),
    ).toBeNull();
    expect(view.getByText("Reach as the person asking")).toBeTruthy();
    cleanup();
    // Its screen, reached by its address, gives no form either.
    const screen = drawAdmin(true, "/admin/plugins/wiki/host-token");
    await screen.view.findByRole("status");
    expect(screen.view.queryByLabelText("Token endpoint")).toBeNull();
    expect(replaced).toEqual([]);
  });

  test("where the deployment can't, nothing is offered", async () => {
    const { view } = drawAdmin(false);
    await view.findByText("Access token");
    await settleReactWork();
    expect(view.queryByText("Reach as the person asking")).toBeNull();
  });
});

describe("Add custom MCP: a server reached as the person asking", () => {
  /** Fills the form for Orders with a token endpoint, Just me left chosen, and adds it. */
  async function addOrders(view: ReturnType<typeof drawAddServer>["view"]) {
    const user = userEvent.setup({ document });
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
    await user.click(
      view.getByRole("button", { name: "Add custom MCP connector" }),
    );
  }

  /*
   * Just me used to be made with a second request after the add, and when that request failed
   * the server stayed everyone's. Where the server takes it, who it is for goes in the add itself.
   */
  test("a token endpoint adds it with replaceApp at an id no app has, just the admin's from that one request", async () => {
    servers = [{ ...wiki, id: "orders", title: "Orders" }];
    const { view, history } = drawAddServer(true);
    await addOrders(view);
    await waitFor(() =>
      expect(replaced).toEqual([
        {
          id: "orders-2",
          body: {
            title: "Orders",
            url: "https://orders.example.com/mcp",
            hostToken: { tokenEndpoint: ENDPOINT },
            visibility: "private",
          },
        },
      ]),
    );
    expect(ReplaceAppBody.safeParse(replaced[0]?.body).success).toBe(true);
    expect(created).toEqual([]);
    await waitFor(() =>
      expect(history.location.pathname).toBe("/admin/plugins"),
    );
    // No second request: nothing could leave it everyone's.
    expect(patched).toEqual([]);
    expect(servers.find((server) => server.id === "orders-2")).toMatchObject({
      visibility: "private",
    });
  });

  test("a server older than that is sent no visibility, and Just me is made next, as before", async () => {
    servers = [{ ...wiki, id: "orders", title: "Orders" }];
    const { view, history } = drawAddServer(true, false);
    await addOrders(view);
    await waitFor(() =>
      expect(patched).toEqual([
        { id: "orders-2", body: { visibility: "private" } },
      ]),
    );
    expect(replaced[0]?.body).not.toHaveProperty("visibility");
    await waitFor(() =>
      expect(history.location.pathname).toBe("/admin/plugins"),
    );
  });

  test.each([
    ["Linear", "mcp-linear", "a catalogue entry's key"],
    ["GitHub", "mcp-github", "a screen of Connections"],
    ["Memory", "mcp-memory", "OpenBot's memory tools"],
    ["Composio Tools", "mcp-composio-tools", "the prefix of a connected app"],
  ])("%s is added as %s, not at %s", async (title, id) => {
    const { view, user } = drawAddServer(true);
    const name = await view.findByLabelText("Name");
    await settleReactWork();
    await user.type(name, title);
    await user.type(
      view.getByLabelText("Server address"),
      "https://mcp.example.com/mcp",
    );
    await user.type(view.getByLabelText(/^Token endpoint/), ENDPOINT);
    await user.click(
      view.getByRole("button", { name: "Add custom MCP connector" }),
    );
    await waitFor(() => expect(replaced.map((call) => call.id)).toEqual([id]));
  });

  test("where the deployment can't, there is no token endpoint to give", async () => {
    const { view } = drawAddServer(false);
    await view.findByLabelText("Name");
    await settleReactWork();
    expect(view.queryByLabelText(/^Token endpoint/)).toBeNull();
  });
});
