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
import { deploymentKeys } from "@/lib/deployment/queries";
import { identityKeys } from "@/lib/identity/queries";
import { type CatalogueItem, pluginKeys } from "@/lib/plugins/queries";
import { Route as ConnectionRoute } from "@/routes/_authed/_app/connections.$key";
import { Route as ConnectionsRoute } from "@/routes/_authed/_app/connections.index";
import { DEPLOYMENT_PATH } from "./admin-settings-api";
import {
  APPS_PATH,
  type AppsFixture,
  answerAppsApi,
  appBody,
  seedAppReads,
  type TodayServer,
} from "./apps-api";
import {
  connectionPage,
  MY_CONNECTIONS_PATH,
  myConnectionPath,
  startResponse,
} from "./connections-api";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function entry(
  key: string,
  title: string,
  auth: CatalogueItem["auth"],
  oneStep: boolean,
): CatalogueItem {
  return {
    key,
    title,
    vendor: title,
    summary: `${title} for your Bots.`,
    docsUrl: "",
    auth,
    perInstance: false,
    oneStep,
  };
}

/** Notion registers its own OAuth client; Google Drive needs one typed in. */
const CATALOGUE = [
  entry("notion", "Notion", "user-oauth", true),
  entry("google-drive", "Google Drive", "user-oauth", false),
  entry("exa", "Exa Search", "none", true),
  entry(
    "exa-authenticated",
    "Exa Search (API key)",
    "deployment-bearer",
    false,
  ),
  entry("routines", "Routines", "builtin", true),
];

/** An app as listApps returns it. Notion registers its own client; Drive needs one. */
function server(key: string): TodayServer {
  return {
    id: key,
    title: CATALOGUE.find((item) => item.key === key)?.title ?? key,
    vendor: key,
    url: `https://${key}.example/mcp`,
    summary: "",
    docsUrl: "",
    provenance: "first-party",
    hasCredential: false,
    toolsRefreshedAt: null,
    lastError: null,
    addedBy: "me",
    dynamicClient: key === "notion",
    authScheme: null,
    tools: [],
    withdrawn: [],
    accountMode: null,
    sharedVendorConnected: false,
    ownerGrants: "any",
    ownerGrantsChosen: null,
  };
}

let servers: TodayServer[] = [];
let connected: string[] = [];
let expired = "";
let composio = false;
const writes: string[] = [];
/** Paths that answer 500, for the states a failed read leaves the page in. */
let failing = new Set<string>();
let catalogue = CATALOGUE;
/** How many apps one page of a list holds; unset, every list is one page. */
let pageSize: number | undefined;

function page(): AppsFixture {
  return {
    catalogue,
    servers,
    botsMayCallBack: true,
    redirectUri: null,
    composioConfigured: composio,
    authorizesPerAction: false,
    pageSize,
  };
}

const originalFetch = global.fetch;
beforeEach(() => {
  servers = [server("notion")];
  connected = [];
  expired = "";
  composio = false;
  writes.length = 0;
  failing = new Set();
  catalogue = CATALOGUE;
  pageSize = undefined;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input).split("?")[0] ?? "";
      if (init?.method && init.method !== "GET") {
        writes.push(`${init.method} ${path}`);
        if (path === APPS_PATH) {
          const { directoryEntryId } = JSON.parse(String(init.body)) as {
            directoryEntryId: string;
          };
          const added = server(directoryEntryId.replace(/^catalogue:/, ""));
          servers = [...servers, added];
          return Response.json(appBody(added), { status: 201 });
        }
        if (path.endsWith("/connect"))
          return startResponse({ connected: true });
        return Response.json({ ok: true });
      }
      if (failing.has(path))
        return Response.json({ error: "Server error" }, { status: 500 });
      const apps = answerAppsApi(input, init, page());
      if (apps) return apps;
      // One connection a page, so a screen that read only the first page would miss the rest.
      if (path === MY_CONNECTIONS_PATH) {
        const at = Number(
          new URL(String(input), "http://t").searchParams.get("cursor") ?? "0",
        );
        const rest = connected.slice(at + 1);
        return connectionPage(
          connected
            .slice(at, at + 1)
            .map((serverId) => ({ serverId, revoked: serverId === expired })),
          rest.length > 0 ? String(at + 1) : null,
        );
      }
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

/**
 * `edition: null` leaves the edition unread (its request fails), and `fetchApps` reads the apps
 * through the fake API rather than starting with them in the cache.
 */
function draw(
  edition: "team" | "personal" | null,
  at = "/connections",
  { fetchApps = false }: { fetchApps?: boolean } = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (edition)
    client.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: edition === "personal",
      edition,
    });
  if (!fetchApps) {
    seedAppReads(client, page());
    client.setQueryData(pluginKeys.connections(), { connections: [] });
  }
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
  const one = (
    ConnectionRoute as unknown as { update: (o: unknown) => unknown }
  ).update({
    id: "/connections/$key",
    path: "/connections/$key",
    getParentRoute: () => app,
  });
  // Where a personal owner's recovery links go; drawn as nothing, it only has to exist.
  const setup = createRoute({
    path: "/settings/setup",
    getParentRoute: () => authed,
    component: () => null,
  });
  const history = createMemoryHistory({ initialEntries: [at] });
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([
        app.addChildren([list as never, one as never]),
        setup,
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

const tile = (view: ReturnType<typeof draw>["view"], key: string) =>
  view.getByTestId(`account-${key}`);

describe("Connections in the personal edition", () => {
  test("an empty personal account opens discovery separately", async () => {
    servers = [];
    const { view, user } = draw("personal");
    await view.findByText("No connectors yet");
    expect(view.queryByTestId("account-notion")).toBeNull();
    await user.click(view.getByRole("tab", { name: "Browse connectors" }));
    await view.findByTestId("account-notion");
  });

  /*
   * An app added here and not connected yet is the person's, under Your apps, never among the apps
   * nobody added (Sam, Deerfield on 1.2.9): in the team edition it is one an admin added for
   * everybody, and in the personal edition the one person added it.
   */
  for (const edition of ["personal", "team"] as const) {
    test(`${edition}: an app added and not connected is under Your apps, Not connected`, async () => {
      const { view, user } = draw(edition);
      const notion = await view.findByTestId("account-notion");
      expect(within(notion).getByTestId("tile-not-connected")).toBeTruthy();
      // In the team edition, with nothing left that nobody added, there is no Browse apps at all.
      const browse = view.queryByRole("tab", { name: "Browse connectors" });
      if (edition === "team") expect(browse).toBeNull();
      else {
        if (!browse) throw new Error("no Browse apps");
        await user.click(browse);
        await waitFor(() =>
          expect(view.queryByTestId("account-notion")).toBeNull(),
        );
      }
    });

    test(`${edition} shows reconnects before healthy accounts in the card grid`, async () => {
      servers = [server("google-drive"), server("notion")];
      connected = ["google-drive", "notion"];
      expired = "notion";
      const { view } = draw(edition);
      await view.findByText("Reconnect");
      const notion = view.getByTestId("account-notion");
      const drive = view.getByTestId("account-google-drive");
      expect(
        notion.compareDocumentPosition(drive) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(view.queryByText("Connect an app")).toBeNull();
    });
  }

  /*
   * The apps and the catalogue are each read a page at a time. Two to a page puts Exa on the second
   * page of the apps and Exa Search (API key) on the second page of the catalogue, so a reader that
   * stopped at the first page would leave both out.
   */
  test("lists every app however many pages the apps and the catalogue take", async () => {
    pageSize = 2;
    servers = [server("notion"), server("google-drive"), server("exa")];
    const { view } = draw("personal", "/connections", { fetchApps: true });
    expect(await view.findByTestId("account-exa")).toBeTruthy();
    expect(within(tile(view, "exa")).getByText("On")).toBeTruthy();
    expect(view.queryByTestId("account-exa-authenticated")).toBeNull();
  });

  test("Routines is not listed: it is on for every Bot and has its own page", async () => {
    servers = [server("notion"), server("routines")];
    for (const at of ["/connections", "/connections?view=catalogue"]) {
      const { view } = draw("personal", at);
      await view.findByTestId(
        at === "/connections" ? "account-notion" : "account-google-drive",
      );
      expect(view.queryByTestId("account-routines")).toBeNull();
      cleanup();
    }
  });

  test("links to the Vault, where saved logins and keys live", async () => {
    servers = [];
    const { view } = draw("personal");
    await view.findByText("No connectors yet");
    expect(
      view.getByRole("link", { name: /^Vault/ }).getAttribute("href"),
    ).toBe("/settings/vault");
    expect(view.queryByRole("link", { name: /Saved logins/ })).toBeNull();
    expect(view.queryByRole("link", { name: /^Keys/ })).toBeNull();
  });

  test("searching finds an app that needs setup", async () => {
    const { view, user } = draw("personal", "/connections?view=catalogue");
    await user.type(
      await view.findByRole("searchbox", { name: "Search connectors" }),
      "drive",
    );
    expect(await view.findByTestId("account-google-drive")).toBeTruthy();
  });

  test("Connect on an app with a client goes straight to your account", async () => {
    // Added and not connected, so under Your apps; its press connects in place.
    const { view, user } = draw("personal");
    await user.click(await view.findByTestId("account-notion"));
    await waitFor(() =>
      expect(writes).toEqual([`POST ${myConnectionPath("notion", "connect")}`]),
    );
  });

  test("Connect on an app nobody added adds it first; one that needs a client set up then opens its page", async () => {
    const { view, user, history } = draw(
      "personal",
      "/connections?view=catalogue",
    );
    await user.click(await view.findByTestId("account-google-drive"));
    await waitFor(() =>
      expect(history.location.pathname).toBe("/connections/google-drive"),
    );
    expect(writes).toEqual([`POST ${APPS_PATH}`]);
  });

  test("Add on an app with no account turns it on and is done", async () => {
    const { view, user } = draw("personal", "/connections?view=catalogue");
    await user.click(await view.findByTestId("account-exa"));
    await waitFor(() => expect(writes).toEqual([`POST ${APPS_PATH}`]));
    await waitFor(() => expect(view.queryByTestId("account-exa")).toBeNull());
  });

  test("Set up opens the app's page, where its key is typed", async () => {
    const { view, user, history } = draw(
      "personal",
      "/connections?view=catalogue",
    );
    await user.click(await view.findByTestId("account-exa-authenticated"));
    await waitFor(() =>
      expect(history.location.pathname).toBe("/connections/exa-authenticated"),
    );
    expect(writes).toEqual([]);
  });

  test("every connection is read, whichever page it is on", async () => {
    servers = [server("notion"), server("google-drive")];
    connected = ["notion", "google-drive"];
    const { view } = draw("personal");
    await waitFor(() =>
      expect(within(tile(view, "notion")).getByText("Connected")).toBeTruthy(),
    );
    expect(
      within(tile(view, "google-drive")).getByText("Connected"),
    ).toBeTruthy();
  });

  test("a connected app opens its page, to choose which Bots use it", async () => {
    connected = ["notion"];
    const { view, user, history } = draw("personal");
    await waitFor(() =>
      expect(within(tile(view, "notion")).getByText("Connected")).toBeTruthy(),
    );
    await user.click(await view.findByTestId("account-notion"));
    await waitFor(() =>
      expect(history.location.pathname).toBe("/connections/notion"),
    );
  });
});

test("with a broker set up, the navigation opens its directory of more apps", async () => {
  composio = true;
  const { view } = draw("personal");
  const browse = await view.findByTestId("account-browse");
  expect(within(browse).getByText("Browse connectors")).toBeTruthy();
  expect(browse.textContent).not.toMatch(/composio/i);
  expect(browse.getAttribute("href")).toBe("/connections/browse/composio");
});

test("the shared toolbar stays above the connections grid", async () => {
  connected = ["notion"];
  const { view } = draw("personal");
  const yours = await view.findByTestId("account-notion");
  const search = view.getByRole("searchbox", { name: "Search connectors" });
  expect(search.closest(".sticky")).toBeTruthy();
  expect(
    search.compareDocumentPosition(yours) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

test("a search that matches nothing says No matches, with no sections and no directory tile under it", async () => {
  composio = true;
  connected = ["notion"];
  const { view, user } = draw("personal");
  await view.findByTestId("account-browse");
  await user.type(
    view.getByRole("searchbox", { name: "Search connectors" }),
    "zzzz",
  );
  expect(await view.findByText("No matches")).toBeTruthy();
  expect(
    view.getByText("Nothing matches “zzzz”. Clear the search to see them all."),
  ).toBeTruthy();
  expect(
    view.container.querySelector(".icon-search:not([aria-hidden])"),
  ).not.toBeNull();
  expect(view.getByTestId("account-browse")).toBeTruthy();
  expect(view.queryByRole("heading", { name: "Your connectors" })).toBeNull();
  expect(view.queryByRole("heading", { name: "Connect an app" })).toBeNull();

  // Cleared, everything is back.
  await user.type(
    view.getByRole("searchbox", { name: "Search connectors" }),
    "{Backspace>4/}",
  );
  expect(await view.findByTestId("account-browse")).toBeTruthy();
  expect(view.queryByText("No matches")).toBeNull();
});

test("in the team edition, a search that matches nothing says No matches", async () => {
  connected = ["notion"];
  const { view, user } = draw("team");
  await view.findByTestId("account-notion");
  await user.type(
    view.getByRole("searchbox", { name: "Search connectors" }),
    "zzzz",
  );
  expect(await view.findByText("No matches")).toBeTruthy();
  expect(view.queryByTestId("account-notion")).toBeNull();
});

describe("an app under Connections in the personal edition", () => {
  test("Routines is every Bot's, with no switch, and leads to the Routines page", async () => {
    servers = [server("notion"), server("routines")];
    const { view } = draw("personal", "/connections/routines");
    expect(
      await view.findByText(
        "Routines are work your Bots do on a schedule. Every Bot can set one up for you.",
      ),
    ).toBeTruthy();
    expect(
      (await view.findByRole("link", { name: /Your routines/ })).getAttribute(
        "href",
      ),
    ).toBe("/routines");
    expect(view.queryByRole("switch")).toBeNull();
    expect(view.queryByText("On")).toBeNull();
  });

  test("is one page: turning it on, your account, and which Bots use it", async () => {
    const { view } = draw("personal", "/connections/notion");
    expect(
      await view.findByRole("switch", { name: "Notion on for your Bots" }),
    ).toBeTruthy();
    expect(view.getByText("Your account")).toBeTruthy();
  });
});

test("the team edition lists connected accounts", async () => {
  connected = ["notion"];
  const { view } = draw("team");
  expect(await view.findByTestId("account-notion")).toBeTruthy();
  expect(view.queryByText("Sign-ins and keys")).toBeNull();
  expect(view.queryByTestId("account-google-drive")).toBeNull();
  expect(view.queryByTestId("account-exa")).toBeNull();
});

test("the team edition's app under Connections is still only your account", async () => {
  const { view } = draw("team", "/connections/notion");
  await view.findAllByText("Notion");
  expect(view.queryByText("On")).toBeNull();
});

/** The notice a failed apps read leaves, found by its words: the page may hold other alerts. */
async function appsAlert(view: ReturnType<typeof draw>["view"]) {
  const words = await view.findByText(/^Couldn't load your connectors\./);
  return words.closest('[role="alert"]') as HTMLElement;
}

describe("when Connections can't list apps", () => {
  test("a failed read in the personal edition offers Retry and Setup, and never names an admin", async () => {
    connected = ["notion"];
    failing = new Set([APPS_PATH]);
    const { view, user } = draw("personal", "/connections", {
      fetchApps: true,
    });
    const alert = await appsAlert(view);
    expect(alert.textContent).toContain("Couldn't load your connectors.");
    expect(alert.textContent).not.toMatch(/admin/i);
    expect(
      within(alert)
        .getByRole("button", { name: "Open Setup" })
        .getAttribute("href"),
    ).toBe("/settings/setup");

    failing = new Set();
    await user.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(await view.findByTestId("account-notion")).toBeTruthy();
    expect(view.queryByText(/Couldn't load your connectors/)).toBeNull();
  });

  test("a failed read in the team edition keeps the admin guidance, with Retry and no Setup link", async () => {
    failing = new Set([MY_CONNECTIONS_PATH]);
    const { view } = draw("team", "/connections", { fetchApps: true });
    const alert = await appsAlert(view);
    expect(alert.textContent).toBe(
      "Couldn't load your connectors. Try again, or ask an admin if it keeps happening.Retry",
    );
    expect(
      within(alert).queryByRole("button", { name: "Open Setup" }),
    ).toBeNull();
    // Nothing is listed as not connected while the connections are unknown.
    expect(view.queryByTestId("account-notion")).toBeNull();
  });

  test("with the edition unread, a failed read says neither admin nor Setup", async () => {
    failing = new Set([APPS_PATH, DEPLOYMENT_PATH]);
    const { view } = draw(null, "/connections", { fetchApps: true });
    const alert = await appsAlert(view);
    expect(alert.textContent).toContain(
      "Couldn't load your connectors. Try again.",
    );
    expect(alert.textContent).not.toMatch(/admin|Setup/);
  });

  test("no apps in the personal edition points the owner at Setup, not an admin", async () => {
    catalogue = [];
    servers = [];
    const { view } = draw("personal");
    expect(await view.findByText("No connectors yet")).toBeTruthy();
    expect(
      view.getByText("Open Setup to configure connectors for this OpenBot."),
    ).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Open Setup" }).getAttribute("href"),
    ).toBe("/settings/setup");
    expect(view.queryByText(/admin/i)).toBeNull();
  });

  test("no apps in the team edition still says an admin turns them on", async () => {
    catalogue = [];
    servers = [];
    const { view } = draw("team");
    expect(
      await view.findByText(
        "Connectors show up here once an admin turns them on.",
      ),
    ).toBeTruthy();
    expect(view.queryByRole("button", { name: "Open Setup" })).toBeNull();
  });
});

test("while the apps and your accounts load, the page draws tiles' shape and no tile says Connect", async () => {
  servers = [];
  const served = global.fetch;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      await gate;
      return served(input, init);
    },
    { preconnect: originalFetch.preconnect },
  );
  const { view } = draw("personal", "/connections", { fetchApps: true });
  expect(
    await view.findByRole("status", { name: "Loading your connectors" }),
  ).toBeTruthy();
  expect(view.queryByTestId("account-notion")).toBeNull();
  expect(view.queryByText("No connectors yet")).toBeNull();

  release();
  expect(await view.findByText("No connectors yet")).toBeTruthy();
  expect(
    view.queryByRole("status", { name: "Loading your connectors" }),
  ).toBeNull();
});
