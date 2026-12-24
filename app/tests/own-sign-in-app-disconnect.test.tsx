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
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  addedByMe,
  Route as ConnectionRoute,
  disconnectedHere,
} from "@/routes/_authed/_app/connections.$key";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import { APPS_PATH, answerAppsApi, type TodayServer } from "./apps-api";
import {
  connectionPage,
  connectionsCall,
  connectionsProblem,
  disconnectionResponse,
  type TodayConnection,
} from "./connections-api";
import { settleReactWork } from "./settle-react-work";

/**
 * AN APP OPENBOT SIGNS YOU IN TO ITSELF, TAKEN BACK.
 *
 * Reported from OpenBot Cloud: a member, with the organization's apps open, added an MCP server by
 * its address that signs each person in, and connected it. On its page "Connected, then Disconnect
 * your Stream account" only said "You can't disconnect here yet", and nothing on the page let them
 * remove the server they had added.
 *
 * Disconnect now ends the connection (disconnectApp), and the page reads as not connected with
 * Connect offered again. Where the app couldn't be asked to end it there, the page says so. And the
 * member who added the app, while apps are open, gets the same switch an admin does to remove it.
 * The API is answered in its own shapes.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const MEMBER = "member@example.com";

function stream(addedBy: string | null): TodayServer {
  return {
    id: "stream",
    title: "Stream",
    vendor: "api.sandbar.com",
    url: "https://api.sandbar.com/mcp",
    provenance: "custom",
    signIn: true,
    dynamicClient: true,
    addedBy,
    tools: [],
    withdrawn: [],
  };
}

let servers: TodayServer[] = [];
let connected: TodayConnection[] = [];
let lockedDown = false;
/** How the server answers a disconnect: the app asked to end it, not asked, or a refusal. */
let disconnectAnswer: "revoked" | "not-asked" | "fails" = "revoked";
const writes: string[] = [];

const originalFetch = global.fetch;
beforeEach(() => {
  servers = [stream(MEMBER)];
  connected = [{ serverId: "stream", scope: "notes:read notes:write" }];
  lockedDown = false;
  disconnectAnswer = "revoked";
  writes.length = 0;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://openbot.invalid");
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.pathname === APPS_SETTING_PATH)
        return appsSettingResponse(lockedDown);
      if (method === "DELETE" && url.pathname.startsWith(`${APPS_PATH}/`)) {
        const id = decodeURIComponent(url.pathname.slice(APPS_PATH.length + 1));
        writes.push(`delete ${id}`);
        servers = servers.filter((server) => server.id !== id);
        return new Response(null, { status: 204 });
      }
      const call = connectionsCall(url.pathname, init);
      if (call?.operation === "list") return connectionPage(connected);
      if (call?.operation === "disconnect") {
        writes.push(`disconnect ${call.appId}`);
        if (disconnectAnswer === "fails")
          return connectionsProblem(
            502,
            "Couldn't disconnect this account. Press Disconnect again. It's safe to repeat. Ask an admin if it keeps happening.",
          );
        connected = connected.filter((row) => row.serverId !== call.appId);
        return disconnectionResponse(disconnectAnswer === "revoked");
      }
      const answered = answerAppsApi(input, init, { servers });
      if (answered) return answered;
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

function draw(email = MEMBER) {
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
    email,
    name: "member",
    role: "member",
  } as never);
  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const shell = createRoute({
    id: "/_app",
    getParentRoute: () => authed,
    component: Outlet,
  });
  const list = createRoute({
    path: "/connections",
    getParentRoute: () => shell,
    component: () => <p data-testid="connections">Connections</p>,
  });
  const page = (
    ConnectionRoute as unknown as { update: (o: unknown) => unknown }
  ).update({
    id: "/connections/$key",
    path: "/connections/$key",
    getParentRoute: () => shell,
  });
  const history = createMemoryHistory({
    initialEntries: ["/connections/stream"],
  });
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([shell.addChildren([list, page as never])]),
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

async function pressDisconnect(
  view: ReturnType<typeof draw>["view"],
  user: ReturnType<typeof draw>["user"],
) {
  await user.click(await view.findByRole("button", { name: /Connected/ }));
  const menu = await view.findByRole("menu");
  await user.click(
    within(menu).getByRole("menuitem", {
      name: "Disconnect your Stream account",
    }),
  );
  // Disconnect asks first, and nothing is sent until it's confirmed.
  const asked = await view.findByRole("dialog");
  expect(writes).toEqual([]);
  await user.click(within(asked).getByRole("button", { name: "Disconnect" }));
  return asked;
}

describe("Disconnect on the page of an app OpenBot signs you in to", () => {
  test("ends the connection, and the page offers Connect again", async () => {
    const { view, user } = draw();
    await pressDisconnect(view, user);
    await waitFor(() => expect(writes).toEqual(["disconnect stream"]));
    await view.findByRole("button", { name: /^Connect(?: |$)/ });
    expect(view.queryByRole("button", { name: /Connected/ })).toBeNull();
    expect(
      view.getByText(
        "No Bot can use this as you. Connecting takes you to api.sandbar.com to approve access.",
      ),
    ).toBeTruthy();
    // Never the placeholder that changed nothing.
    expect(view.queryByText(/can't disconnect here yet/)).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
  });

  test("says what is still standing where the app couldn't be asked to end it", async () => {
    disconnectAnswer = "not-asked";
    const { view, user } = draw();
    await pressDisconnect(view, user);
    await view.findByText(disconnectedHere("Stream", "api.sandbar.com"));
    expect(view.getByRole("button", { name: /^Connect(?: |$)/ })).toBeTruthy();
  });

  test("a disconnect the server refused says so, and the app stays connected", async () => {
    disconnectAnswer = "fails";
    const { view, user } = draw();
    const asked = await pressDisconnect(view, user);
    // Said in the dialog that asked, which stays open so they can try again.
    const alert = await within(asked).findByRole("alert");
    expect(alert.textContent).toContain("Couldn't disconnect this account.");
    expect(view.getByRole("dialog")).toBe(asked);
    // Said once: not again on the page behind the dialog.
    expect(view.getAllByRole("alert", { hidden: true })).toHaveLength(1);
    await user.click(within(asked).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(view.getByRole("button", { name: /Connected/ })).toBeTruthy();
  });
});

describe("removing the app, for a member, while apps are open", () => {
  test("the member who added it gets Delete, and it removes the app once they confirm", async () => {
    const { view, history, user } = draw();
    const row = await view.findByTestId("added-server-delete");
    // Added by its address: no switch, and Delete asks first, nothing going until then.
    expect(view.queryByRole("switch")).toBeNull();
    await user.click(within(row).getByRole("button", { name: "Delete" }));
    const asked = await view.findByRole("dialog");
    expect(writes).toEqual([]);
    await user.click(within(asked).getByRole("button", { name: "Delete" }));
    await waitFor(() => {
      expect(writes).toEqual(["delete stream"]);
      expect(history.location.pathname).toBe("/connections");
    });
  });

  test("a member who didn't add it never gets it", async () => {
    const { view } = draw("someone-else@example.com");
    await view.findByText("Your account");
    await settleReactWork();
    expect(view.queryByTestId("added-server-delete")).toBeNull();
  });

  test("locked down, not even the member who added it", async () => {
    lockedDown = true;
    const { view } = draw();
    await view.findByText("Your account");
    await settleReactWork();
    expect(view.queryByTestId("added-server-delete")).toBeNull();
  });

  test("who added it is matched the way the server matches it", () => {
    expect(addedByMe("Member@Example.com ", MEMBER)).toBe(true);
    expect(addedByMe(null, MEMBER)).toBe(false);
    expect(addedByMe("other@example.com", MEMBER)).toBe(false);
  });
});
