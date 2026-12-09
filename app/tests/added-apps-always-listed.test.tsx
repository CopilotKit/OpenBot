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
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { identityKeys } from "@/lib/identity/queries";
import { Route as AppRoute } from "@/routes/_authed/_app/connections.$key";
import { Route as BrowseRoute } from "@/routes/_authed/_app/connections.browse.composio";
import { Route as ConnectionsRoute } from "@/routes/_authed/_app/connections.index";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import {
  answerAppsApi,
  type TodayDirectoryApp,
  type TodayServer,
} from "./apps-api";
import { connectionPage, connectionsCall } from "./connections-api";
import { settleReactWork } from "./settle-react-work";

/**
 * EVERY SERVER SOMEBODY ADDED BY ITS ADDRESS IS UNDER YOUR APPS, WHATEVER STATE IT IS IN.
 *
 * Reported from OpenBot Cloud on 2026-12-09 by the owner of an organization with eleven servers added
 * by their address, every one signing each person in. He had signed in to two (Fireflies and
 * PostHog), and those two were the only ones on Apps. The other nine, four of which he had added
 * himself, were on neither tab: Your apps listed only what was in use, and Browse apps is Composio's
 * directory there, which never lists a server added by its address.
 *
 * His own servers, as the API answered them (their ids, names, addresses and sign-in), against the
 * real Connections route, in the team edition, with the directory set up, as the owner.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function byAddress(
  id: string,
  title: string,
  url: string,
  more: Partial<TodayServer> = {},
): TodayServer {
  return {
    id,
    title,
    url,
    vendor: new URL(url).host,
    summary: "",
    provenance: "custom",
    signIn: true,
    addedBy: "david@copilotkit.ai",
    tools: [{ name: "search", description: "Search." }],
    ...more,
  };
}

/** His organization's servers added by address, in Cloud on 2026-12-09. */
const HIS_SERVERS: TodayServer[] = [
  byAddress("clay-mcp", "Clay", "https://api.clay.com/v3/mcp"),
  byAddress("cognee", "Cognee", "https://mcp.aws.cognee.ai/mcp"),
  byAddress("fireflies-mcp", "Fireflies.ai", "https://api.fireflies.ai/mcp"),
  byAddress("neon-mcp", "Neon MCP", "https://mcp.neon.tech/mcp"),
  byAddress("posthog-mcp", "PostHog", "https://mcp.posthog.com/mcp"),
  byAddress("railway-mcp", "Railway", "https://mcp.railway.com"),
  byAddress("sanity-mcp", "Sanity", "https://mcp.sanity.io"),
  byAddress("scarf", "Scarf", "https://api.scarf.sh/mcp", { tools: [] }),
  byAddress("spotify", "Spotify", "https://mcphub.example.com/mcp"),
  byAddress("stream", "Stream", "https://api.sandbar.com/mcp"),
  byAddress("vercel-mcp", "Vercel", "https://mcp.vercel.com"),
];
/** The two he had signed in to. */
const HIS_CONNECTIONS = ["fireflies-mcp", "posthog-mcp"];

const DIRECTORY: TodayDirectoryApp[] = [
  {
    slug: "gmail",
    name: "Gmail",
    description: "Email.",
    logo: null,
    categories: [],
    actionCount: 12,
    connection: { kind: "consent" },
  },
];

let servers: TodayServer[] = [];
let connected: string[] = [];
/** Every app the page asked the server to remove (deleteApp), in order. */
const deletes: string[] = [];
const originalFetch = global.fetch;
beforeEach(() => {
  servers = HIS_SERVERS;
  connected = HIS_CONNECTIONS;
  deletes.length = 0;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://openbot.invalid");
      if (url.pathname === APPS_SETTING_PATH) return appsSettingResponse(true);
      const removing = /\/apps\/([^/]+)$/.exec(url.pathname);
      if ((init?.method ?? "GET").toUpperCase() === "DELETE" && removing) {
        const id = decodeURIComponent(removing[1] ?? "");
        deletes.push(id);
        servers = servers.filter((server) => server.id !== id);
        return new Response(null, { status: 204 });
      }
      const call = connectionsCall(url.pathname, init);
      if (call?.operation === "list")
        return connectionPage(
          connected.map((serverId) => ({
            serverId,
            connectedAt: "2026-12-04T17:46:30.000Z",
          })),
        );
      const answered = answerAppsApi(input, init, {
        servers,
        catalogue: [],
        directory: DIRECTORY,
        composioConfigured: true,
        provider: "composio",
        botsMayCallBack: true,
      });
      if (answered) return answered;
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

/** OpenBot Cloud: the team edition, as the organization's owner. */
function draw(at = "/connections", realPage = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    hostedSignIn: true,
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "usr_owner",
    email: "david@copilotkit.ai",
    name: "David",
    role: "owner",
  } as never);
  client.setQueryData(identityKeys.links(), []);
  client.setQueryData(identityKeys.providers(), {
    slack: false,
    github: false,
  });
  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const app = createRoute({
    id: "/_app",
    getParentRoute: () => authed,
    component: Outlet,
  });
  const list = (
    ConnectionsRoute as unknown as { update: (o: unknown) => unknown }
  ).update({
    id: "/connections/",
    path: "/connections/",
    getParentRoute: () => app,
  });
  const browse = (
    BrowseRoute as unknown as { update: (o: unknown) => unknown }
  ).update({
    id: "/connections/browse/composio",
    path: "/connections/browse/composio",
    getParentRoute: () => app,
  });
  const page = realPage
    ? (AppRoute as unknown as { update: (o: unknown) => unknown }).update({
        id: "/connections/$key",
        path: "/connections/$key",
        getParentRoute: () => app,
      })
    : createRoute({
        path: "/connections/$key",
        getParentRoute: () => app,
        validateSearch: (search: Record<string, unknown>) => search,
        component: () => <p data-testid="app-page">the app's page</p>,
      });
  const history = createMemoryHistory({ initialEntries: [at] });
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([
        app.addChildren([list as never, browse as never, page as never]),
      ]),
    ]),
    history,
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, history, user: userEvent.setup({ document }) };
}

test("every server his organization added by its address is under Your apps, with Connect where he hasn't signed in", async () => {
  const { view } = draw();
  await view.findByTestId("account-clay-mcp");
  for (const server of HIS_SERVERS) {
    const tile = view.getByTestId(`account-${server.id}`);
    if (HIS_CONNECTIONS.includes(server.id)) {
      expect(tile.textContent).toContain("Connected");
      expect(within(tile).queryByTestId("tile-not-connected")).toBeNull();
    } else {
      expect(within(tile).getByTestId("tile-not-connected")).toBeTruthy();
      expect(tile.textContent).toContain("Connect");
    }
  }
  expect(view.getByText(`${HIS_SERVERS.length} apps`)).toBeTruthy();
});

test("one press of a server he hasn't signed in to opens its page with the sign-in started", async () => {
  const { view, user, history } = draw();
  const tile = await view.findByTestId("account-vercel-mcp");
  await user.click(tile);
  await waitFor(() =>
    expect(history.location.pathname).toBe("/connections/vercel-mcp"),
  );
  expect(history.location.search).toContain("connect=true");
});

test("one that couldn't be reached stays under Your apps, to try again", async () => {
  servers = [
    byAddress(
      "bi-data",
      "bi-data",
      "https://trading-published-selections-gourmet.trycloudflare.com/mcp",
      {
        signIn: false,
        tools: [],
        lastError: "The server answered 502.",
      },
    ),
  ];
  connected = [];
  const { view, user, history } = draw();
  const tile = await view.findByTestId("account-bi-data");
  expect(tile.textContent).toContain("Needs attention");
  expect(tile.textContent).toContain("Try again");
  await user.click(tile);
  await waitFor(() =>
    expect(history.location.pathname).toBe("/connections/bi-data"),
  );
  expect(history.location.search).toContain("connect=true");
});

/*
 * THE TRIGGER, found by the reporter on staging: just after adding a server, its page said "On for
 * everyone", and turning that off to keep the server to himself deleted it for everyone (deleteApp),
 * so it was on no tab at all. Cloud's audit trail shows it twice, five and nine seconds after each add.
 * Off is removal that can't be switched back for a server added by its address, so it is asked first,
 * and until it is confirmed the server stays, on, under Your apps.
 */
test("turning off a server he just added asks first, and Cancel keeps it under Your apps", async () => {
  servers = [
    byAddress(
      "sample-revops-data",
      "Sample RevOps data",
      "https://trading-published-selections-gourmet.trycloudflare.com/mcp",
      { signIn: false },
    ),
  ];
  connected = [];
  const { view, user, history } = draw("/connections/sample-revops-data", true);
  const name = "Sample RevOps data on for everyone in the organization";
  await user.click(await view.findByRole("switch", { name }));
  const asked = await view.findByRole("dialog");
  expect(
    within(asked).getByRole("heading", {
      name: "Remove Sample RevOps data for everyone?",
    }),
  ).toBeTruthy();
  expect(deletes).toEqual([]);
  await user.click(within(asked).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(view.getByRole("switch", { name }).getAttribute("aria-checked")).toBe(
    "true",
  );
  expect(deletes).toEqual([]);

  await history.push("/connections");
  const tile = await view.findByTestId("account-sample-revops-data");
  expect(tile.textContent).toContain("On");
});

test("confirming the removal is what removes it", async () => {
  servers = [
    byAddress(
      "sample-revops-data",
      "Sample RevOps data",
      "https://bi.example.com/mcp",
      { signIn: false },
    ),
  ];
  connected = [];
  const { view, user } = draw("/connections/sample-revops-data", true);
  await user.click(
    await view.findByRole("switch", {
      name: "Sample RevOps data on for everyone in the organization",
    }),
  );
  const asked = await view.findByRole("dialog");
  await user.click(within(asked).getByRole("button", { name: "Remove it" }));
  await waitFor(() => expect(deletes).toEqual(["sample-revops-data"]));
});
