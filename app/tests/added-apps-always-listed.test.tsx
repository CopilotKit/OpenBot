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
import type { UpdateAppRequest } from "@/lib/api/generated/model";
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
  updateAppBody,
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
    // The directory's own words for it, as staging listed them: longer than a row has room for.
    description:
      "Gmail is Google’s email service, featuring spam protection, search functions, and seamless integration with other G Suite apps for productivity",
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
/** Every change the page asked the server to make to an app (updateApp), in order. */
const patches: { id: string; body: UpdateAppRequest }[] = [];
const originalFetch = global.fetch;
beforeEach(() => {
  servers = HIS_SERVERS.map((server) => ({ ...server }));
  connected = HIS_CONNECTIONS;
  deletes.length = 0;
  patches.length = 0;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://openbot.invalid");
      if (url.pathname === APPS_SETTING_PATH) return appsSettingResponse(true);
      const removing = /\/apps\/([^/]+)$/.exec(url.pathname);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "DELETE" && removing) {
        const id = decodeURIComponent(removing[1] ?? "");
        deletes.push(id);
        servers = servers.filter((server) => server.id !== id);
        return new Response(null, { status: 204 });
      }
      if (method === "PATCH" && removing) {
        const id = decodeURIComponent(removing[1] ?? "");
        const body = JSON.parse(String(init?.body)) as UpdateAppRequest;
        patches.push({ id, body });
        const standing = servers.find((server) => server.id === id);
        if (standing) return Response.json(updateAppBody(standing, body));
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
  expect(view.getByText(`${HIS_SERVERS.length} connectors`)).toBeTruthy();
});

test("one press of a server he hasn't signed in to opens its page with the sign-in started", async () => {
  const { view, user, history } = draw();
  const tile = await view.findByTestId("account-vercel-mcp");
  await user.click(tile);
  await waitFor(() =>
    expect(history.location.pathname).toBe("/connections/vercel-mcp"),
  );
  // The press goes on in router state, never the address a link could carry.
  expect(history.location.state.connectPressed).toBe(true);
  expect(history.location.search).not.toContain("connect");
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
  // The press goes on in router state, never the address a link could carry.
  expect(history.location.state.connectPressed).toBe(true);
  expect(history.location.search).not.toContain("connect");
});

/*
 * THE TRIGGER, found by the reporter on staging: just after adding a server, its page said "On for
 * everyone", and turning that off to keep the server to himself deleted it for everyone (deleteApp),
 * so it was on no tab at all. Cloud's audit trail shows it twice, five and nine seconds after each add.
 * A server added by its address has no switch now: who it's for is a choice of its own, which never
 * deletes it, and Delete is a button that asks first.
 */
test("keeping a server he just added to himself only changes who it's for, and never deletes it", async () => {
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
  const row = await view.findByTestId("added-server-audience");
  expect(view.queryByRole("switch")).toBeNull();
  await user.click(
    within(row).getByRole("combobox", {
      name: "Who Sample RevOps data is for",
    }),
  );
  await user.click(await view.findByRole("option", { name: "Just me" }));
  // Taking it from everybody else is asked first.
  const asked = await view.findByRole("dialog");
  expect(patches).toEqual([]);
  await user.click(
    within(asked).getByRole("button", { name: "Make it just mine" }),
  );
  await waitFor(() =>
    expect(patches).toEqual([
      { id: "sample-revops-data", body: { visibility: "private" } },
    ]),
  );
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(deletes).toEqual([]);
  expect(history.location.pathname).toBe("/connections/sample-revops-data");

  await history.push("/connections");
  const tile = await view.findByTestId("account-sample-revops-data");
  expect(tile.textContent).toContain("On");
});

test("Delete removes it only once he confirms, and the confirm says everyone loses it", async () => {
  servers = [
    byAddress(
      "sample-revops-data",
      "Sample RevOps data",
      "https://bi.example.com/mcp",
      { signIn: false },
    ),
  ];
  connected = [];
  const { view, user, history } = draw("/connections/sample-revops-data", true);
  const row = await view.findByTestId("added-server-delete");
  await user.click(within(row).getByRole("button", { name: "Delete" }));
  const asked = await view.findByRole("dialog");
  expect(
    within(asked).getByRole("heading", {
      name: "Delete Sample RevOps data for everyone?",
    }),
  ).toBeTruthy();
  // Who loses it is what the confirm is for.
  expect(asked.textContent).toContain("everyone in the organization");
  expect(deletes).toEqual([]);
  await user.click(within(asked).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(deletes).toEqual([]);

  await user.click(within(row).getByRole("button", { name: "Delete" }));
  await user.click(
    within(await view.findByRole("dialog")).getByRole("button", {
      name: "Delete",
    }),
  );
  await waitFor(() => expect(deletes).toEqual(["sample-revops-data"]));
  await waitFor(() => expect(history.location.pathname).toBe("/connections"));
  expect(patches).toEqual([]);
});

/*
 * In the new design the same servers are rows, under Connected accounts, with Add connector above
 * them: each says where it stands, and one he hasn't signed in to still opens with its sign-in started.
 */
test("in the new design every server is a row that says where it stands, under Add connector", async () => {
  document.documentElement.setAttribute("data-redesign", "");
  try {
    const { view, user, history } = draw();
    await view.findByTestId("account-clay-mcp");
    const add = view.getByRole("link", { name: /Add connector/ });
    expect(add.getAttribute("href")).toBe("/connections/browse/composio");
    for (const server of HIS_SERVERS) {
      const row = view.getByTestId(`account-${server.id}`);
      expect(row.getAttribute("data-slot")).toBe("item");
      expect(row.textContent).toContain(
        HIS_CONNECTIONS.includes(server.id) ? "Connected" : "Not connected",
      );
    }
    await user.click(view.getByTestId("account-vercel-mcp"));
    await waitFor(() =>
      expect(history.location.pathname).toBe("/connections/vercel-mcp"),
    );
    expect(history.location.state.connectPressed).toBe(true);
  } finally {
    document.documentElement.removeAttribute("data-redesign");
  }
});

/**
 * A server that sends the newer connector fields (each connection's account and Bots, the
 * directory's categories and the action a search matched), on top of today's answers. Records the
 * directory reads asked of it.
 */
function newerServer(): URL[] {
  const today = global.fetch;
  const asked: URL[] = [];
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const answer = await today(input, init);
      const url = new URL(String(input), "http://openbot.invalid");
      if (connectionsCall(url.pathname, init)?.operation === "list") {
        const body = await answer.json();
        body.connections = body.connections.map(
          (connection: { appId: string }) => ({
            ...connection,
            accountName: "david@copilotkit.ai",
            botIds: connection.appId === "posthog-mcp" ? ["b1", "b2"] : ["b1"],
          }),
        );
        return Response.json(body);
      }
      if (url.pathname.endsWith("/app-directory")) {
        asked.push(url);
        const body = await answer.json();
        body.categories = ["Analytics", "Email"];
        if (url.searchParams.get("matchActions") === "true")
          body.entries = body.entries.map((entry: object) => ({
            ...entry,
            matchedAction: "Send email",
          }));
        return Response.json(body);
      }
      return answer;
    },
    { preconnect: originalFetch.preconnect },
  );
  return asked;
}

test("in the new design a connected row says whose account it is and how many Bots use it, where the server says", async () => {
  newerServer();
  document.documentElement.setAttribute("data-redesign", "");
  try {
    const { view } = draw();
    const posthog = await view.findByTestId("account-posthog-mcp");
    await waitFor(() =>
      expect(posthog.textContent).toContain("david@copilotkit.ai"),
    );
    expect(posthog.textContent).toContain("2 Bots");
    expect(view.getByTestId("account-fireflies-mcp").textContent).toContain(
      "1 Bot",
    );
    // Not connected: no account to name and no Bots to count.
    const clay = view.getByTestId("account-clay-mcp");
    expect(clay.textContent).toContain("Not connected");
    expect(clay.textContent).not.toContain("Bot");
  } finally {
    document.documentElement.removeAttribute("data-redesign");
  }
});

test("in the new design Add connector filters by the server's categories and searches actions, where the server takes them", async () => {
  const asked = newerServer();
  document.documentElement.setAttribute("data-redesign", "");
  try {
    const { view, user } = draw("/connections/browse/composio");
    const menu = await view.findByRole("combobox", {
      name: "Browse connectors",
    });
    await user.click(menu);
    await user.click(await view.findByRole("option", { name: "Email" }));
    await waitFor(() =>
      expect(
        asked.some((url) => url.searchParams.get("category") === "Email"),
      ).toBe(true),
    );
    const search = view.getByRole("searchbox", { name: "Search connectors" });
    expect(search.getAttribute("placeholder")).toBe("Search apps and actions");
    await user.type(search, "mail");
    await waitFor(() =>
      expect(
        asked.some(
          (url) =>
            url.searchParams.get("search") === "mail" &&
            url.searchParams.get("matchActions") === "true",
        ),
      ).toBe(true),
    );
    const gmail = await view.findByTestId("directory-gmail");
    await waitFor(() => expect(gmail.textContent).toContain("Send email"));
  } finally {
    document.documentElement.removeAttribute("data-redesign");
  }
});

test("in the new design Add connector lists the directory as rows, chosen from its menu, with a custom connector below", async () => {
  document.documentElement.setAttribute("data-redesign", "");
  try {
    const { view, user } = draw("/connections/browse/composio");
    await view.findByRole("heading", { level: 1, name: /Add connector/ });
    expect(
      view.getByRole("searchbox", { name: "Search connectors" }),
    ).toBeTruthy();
    const custom = view.getByRole("link", { name: /Add custom MCP connector/ });
    expect(custom.getAttribute("href")).toBe("/connections/new");
    const menu = view.getByRole("combobox", { name: "Browse connectors" });
    expect(menu.textContent).toBe("Suggested");
    /*
     * FOUND ON STAGING (1.5, E2E 324): the design's filter menu is its words and a plain down chevron,
     * where this one drew shadcn's up-and-down chevron in a box. The chevron is the compact filter
     * Select's own, so search's Bot filter has it too.
     */
    expect(
      [...menu.querySelectorAll("svg")].map((icon) =>
        icon.classList.contains("icon-chevron-down"),
      ),
    ).toEqual([true]);
    await user.click(menu);
    await user.click(
      await view.findByRole("option", { name: "All connectors" }),
    );
    const gmail = await view.findByTestId("directory-gmail");
    expect(gmail.getAttribute("data-slot")).toBe("item");
    // The design's "Connect ›": a text link, not a bordered button, and still a button by its name.
    const connect = within(gmail).getByRole("button", {
      name: "Connect Gmail",
    });
    expect(connect.getAttribute("data-button-variant")).not.toBe("outline");
    expect(connect.querySelector(".icon-chevron-right")).toBeTruthy();
    // One line on the row, the whole description kept for a pointer and a screen reader.
    const about = gmail.querySelector('[data-slot="item-description"]');
    expect(about?.getAttribute("title")).toBe(DIRECTORY[0]?.description);
    expect(about?.textContent).toBe(DIRECTORY[0]?.description);
    // A row, not a card: the card's action count is not drawn.
    expect(gmail.textContent).not.toContain("actions");
  } finally {
    document.documentElement.removeAttribute("data-redesign");
  }
});
