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
import { Route as ConnectionsRoute } from "@/routes/_authed/_app/connections.index";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import {
  answerAppsApi,
  type TodayCatalogueItem,
  type TodayDirectoryApp,
  type TodayServer,
} from "./apps-api";
import { connectionPage, connectionsCall } from "./connections-api";
import { settleReactWork } from "./settle-react-work";

/**
 * EVERY APP AN ADMIN ADDED IS ON A MEMBER'S OWN APPS LIST BEFORE THEY CONNECT IT.
 *
 * Reported by Sam in dogfooding (Deerfield, on 1.2.9, still on main): an app an admin turned on for
 * the whole organization was on a member's Your apps only once that member had connected it. Until
 * then it was mixed in with the apps nobody had added, so members didn't know it was there for them.
 * #3243 fixed this for servers added by their address only; a catalogue app (Notion, Google Drive) and
 * a directory app (Gmail through Composio or Arcade) still went to Browse apps.
 *
 * Claude's Team plan lists a connector the owner added in every member's Connectors, with Connect
 * (support.claude.com/en/articles/11176164); ChatGPT Business lists the apps an admin enabled, and the
 * member connects one there (help.openai.com/en/articles/11509118). So do we: under Your apps, Not
 * connected, with Connect, and one press starts the sign-in.
 *
 * The real Connections route, in the team edition, as a member, with apps locked down.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const CATALOGUE: TodayCatalogueItem[] = [
  {
    key: "notion",
    title: "Notion",
    summary: "Pages and databases in your workspace.",
    auth: "user-oauth",
    oneStep: true,
  },
  {
    key: "google-drive",
    title: "Google Drive",
    summary: "Files in your Drive.",
    auth: "user-oauth",
    oneStep: true,
  },
];

/** What the admin added for everybody: Notion from the catalogue, Gmail from the directory. */
const ADDED: TodayServer[] = [
  {
    id: "notion",
    title: "Notion",
    provenance: "first-party",
    url: "https://mcp.notion.com/mcp",
    addedBy: "admin@deerfield.example",
    hasCredential: true,
  },
  {
    id: "composio-gmail",
    title: "Gmail",
    provenance: "composio",
    url: "composio://gmail",
    authScheme: "OAUTH2",
    accountMode: "personal",
    addedBy: "admin@deerfield.example",
  },
];

const DIRECTORY: TodayDirectoryApp[] = [
  {
    slug: "gmail",
    name: "Gmail",
    description: "Email.",
    logo: null,
    categories: [],
    actionCount: 12,
    connection: { kind: "consent" },
    enabled: true,
  },
];

let directory = true;
const originalFetch = global.fetch;
beforeEach(() => {
  directory = true;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://openbot.invalid");
      // Locked down: a member asks an admin for an app nobody has added.
      if (url.pathname === APPS_SETTING_PATH) return appsSettingResponse(false);
      const call = connectionsCall(url.pathname, init);
      // The member has connected nothing yet.
      if (call?.operation === "list") return connectionPage([]);
      const answered = answerAppsApi(input, init, {
        servers: ADDED,
        catalogue: CATALOGUE,
        directory: DIRECTORY,
        composioConfigured: directory,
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

/** The team edition, as a member. */
function draw(at = "/connections") {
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
    id: "usr_member",
    email: "sam@deerfield.example",
    name: "Sam",
    role: "member",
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
  const page = createRoute({
    path: "/connections/$key",
    getParentRoute: () => app,
    validateSearch: (search: Record<string, unknown>) => search,
    component: () => <p data-testid="app-page">the app's page</p>,
  });
  const browse = createRoute({
    path: "/connections/browse/composio",
    getParentRoute: () => app,
    component: () => <p data-testid="directory">the directory</p>,
  });
  const history = createMemoryHistory({ initialEntries: [at] });
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([
        app.addChildren([list as never, page as never, browse as never]),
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

test("a catalogue app and a directory app the admin added are under the member's Your apps, Not connected, before they connect", async () => {
  const { view } = draw();
  for (const id of ["notion", "composio-gmail"]) {
    const tile = await view.findByTestId(`account-${id}`);
    expect(within(tile).getByTestId("tile-not-connected")).toBeTruthy();
  }
  // Google Drive is in the catalogue and nobody added it: it is not the member's.
  expect(view.queryByTestId("account-google-drive")).toBeNull();
  expect(view.getByText("2 connectors")).toBeTruthy();
});

test("one press of an app the admin added opens its page with the sign-in started", async () => {
  const { view, user, history } = draw();
  await user.click(await view.findByTestId("account-notion"));
  await waitFor(() =>
    expect(history.location.pathname).toBe("/connections/notion"),
  );
  // The press goes on in router state, never the address a link could carry.
  expect(history.location.state.connectPressed).toBe(true);
  expect(history.location.search).not.toContain("connect");
});

test("with no directory, Browse apps keeps only the apps nobody has added", async () => {
  directory = false;
  const { view, user, history } = draw();
  const tile = await view.findByTestId("account-notion");
  expect(within(tile).getByTestId("tile-not-connected")).toBeTruthy();
  await user.click(view.getByRole("tab", { name: "Browse connectors" }));
  await waitFor(() => expect(history.location.search).toContain("catalogue"));
  await waitFor(() => expect(view.queryByTestId("account-notion")).toBeNull());
});
