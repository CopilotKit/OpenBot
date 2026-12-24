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
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PluginPage } from "@/components/manage/plugin-page";
import { agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { disconnectedHere } from "@/lib/connections/disconnected-here";
import { deploymentKeys } from "@/lib/deployment/queries";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import {
  type AppsFixture,
  answerAppsApi,
  type TodayCatalogueItem,
  type TodayServer,
} from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import {
  connectionPage,
  connectionsCall,
  connectionsProblem,
  disconnectionResponse,
  startResponse,
  type TodayConnection,
} from "./connections-api";
import { settleReactWork } from "./settle-react-work";

/**
 * DISCONNECT ON THE APP'S PAGE, FOR AN APP OPENBOT SIGNS YOU IN TO ITSELF.
 *
 * Reported from OpenBot Desktop 1.2.9: Fireflies.ai, added as its own MCP server that signs each
 * person in, read "Connected" under "Your account" with nothing to press. Google Sheets, from the
 * directory, has Disconnect on the same row. The only control on the Fireflies page was its switch,
 * which turns the app off for every Bot, so a person could not take their own account back.
 *
 * The same row draws every app OpenBot signs in to itself: a server added by its address that signs
 * each person in (Fireflies), and a catalogue app (Notion), in the personal edition and on an admin's
 * page in the team edition. Each now has Disconnect under the row, as a directory app does. Pressing
 * it ends the account (disconnectApp), and the row goes back to Connect. The API is answered in its
 * own shapes.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

/** Fireflies.ai, added by its own MCP server's address, which signs each person in. */
const fireflies: TodayServer = {
  id: "fireflies",
  title: "Fireflies.ai",
  vendor: "api.fireflies.ai",
  url: "https://api.fireflies.ai/mcp",
  summary: "",
  docsUrl: "",
  provenance: "custom",
  hasCredential: false,
  toolsRefreshedAt: null,
  lastError: null,
  addedBy: "me@example.com",
  dynamicClient: true,
  signIn: true,
  authScheme: null,
  tools: [],
  withdrawn: [],
  accountMode: null,
  sharedVendorConnected: false,
  ownerGrants: "any",
  ownerGrantsChosen: null,
};
/** Notion from OpenBot's catalogue, signed in to by OpenBot itself. */
const notionEntry: TodayCatalogueItem = {
  key: "notion",
  title: "Notion",
  vendor: "Notion",
  summary: "Pages and databases.",
  docsUrl: "",
  auth: "user-oauth",
  perInstance: false,
};
const notion: TodayServer = {
  ...fireflies,
  id: "notion",
  title: "Notion",
  vendor: "Notion",
  url: "https://mcp.notion.com/mcp",
  provenance: "first-party",
  hasCredential: true,
  dynamicClient: false,
  signIn: false,
};

const FIXTURE: AppsFixture = {
  catalogue: [notionEntry],
  servers: [fireflies, notion],
  botsMayCallBack: true,
  redirectUri: "https://openbot.example/callback",
  composioConfigured: true,
  authorizesPerAction: false,
  provider: "composio",
};

let rows: TodayConnection[] = [];
/** How the server answers a disconnect: the app asked to end it, not asked, or a refusal. */
let disconnectAnswer: "revoked" | "not-asked" | "fails" = "revoked";
const writes: string[] = [];

const originalFetch = global.fetch;
beforeEach(() => {
  rows = [
    { serverId: "fireflies", scope: "" },
    { serverId: "notion", scope: "read" },
  ];
  disconnectAnswer = "revoked";
  writes.length = 0;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://openbot.invalid").pathname;
      if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
      if (path === APP_ACCESS_REQUESTS_PATH)
        return appAccessRequestsResponse([]);
      const call = connectionsCall(input, init);
      if (call?.operation === "list") return connectionPage(rows);
      if (call?.operation === "connect") {
        writes.push(`connect ${call.appId}`);
        return startResponse({
          authorizationUrl: `https://sign-in.example/${call.appId}`,
        });
      }
      if (call?.operation === "disconnect") {
        writes.push(`disconnect ${call.appId}`);
        if (disconnectAnswer === "fails")
          return connectionsProblem(
            502,
            "Couldn't disconnect this account. Press Disconnect again. It's safe to repeat. Ask an admin if it keeps happening.",
          );
        rows = rows.filter((row) => row.serverId !== call.appId);
        return disconnectionResponse(disconnectAnswer === "revoked");
      }
      const apps = answerAppsApi(input, init, FIXTURE);
      if (apps) return apps;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

/** An app's page, as OpenBot Desktop's one person reads it, or as an admin does in the team edition. */
function draw(key: string, edition: "personal" | "team") {
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queries.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: edition === "personal",
    edition,
    hostedSignIn: edition === "team",
  });
  queries.setQueryData(authKeys.currentUser(), {
    id: "usr_me",
    email: "me@example.com",
    name: "Me",
    role: "admin",
  } as never);
  const bots = [{ id: "bot-1", name: "General Assistant", hidden: false }];
  queries.setQueryData(agentKeys.list(false), bots);
  queries.setQueryData(agentKeys.list(true), bots);
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <PluginPage pluginKey={key} />,
    }),
  });
  const view = render(
    <QueryClientProvider client={queries}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, user: userEvent.setup({ document }) };
}

/** The "Your account" row, by its title. */
async function accountRow(view: ReturnType<typeof draw>["view"]) {
  const title = await view.findByText("Your account");
  const row = title.closest("[data-slot=item]");
  if (!(row instanceof HTMLElement)) throw new Error("no account row");
  return row;
}

/** Confirm in the dialog a Disconnect opens; nothing is sent until its Disconnect is pressed. */
async function confirmDisconnect(
  view: ReturnType<typeof draw>["view"],
  user: ReturnType<typeof draw>["user"],
) {
  const asked = await view.findByRole("dialog");
  expect(writes).toEqual([]);
  await user.click(within(asked).getByRole("button", { name: "Disconnect" }));
  return asked;
}

const CASES = [
  ["fireflies", "Fireflies.ai", "personal", "a server added by its address"],
  ["fireflies", "Fireflies.ai", "team", "a server added by its address"],
  ["notion", "Notion", "personal", "a catalogue app"],
  ["notion", "Notion", "team", "a catalogue app"],
] as const;

describe("Disconnect on the page of an app OpenBot signs you in to", () => {
  test.each(CASES)(
    "%s (%s) in the %s edition: Disconnect ends the account, and the row goes back to Connect",
    async (key, _title, edition) => {
      const { view, user } = draw(key, edition);
      const row = await accountRow(view);
      await waitFor(() => expect(row.textContent).toContain("Connected."));
      // Under the row, on a line of its own, as a directory app's Disconnect is.
      const footer = row.querySelector("[data-slot=item-footer]");
      expect(footer).not.toBeNull();
      const disconnect = within(footer as HTMLElement).getByRole("button", {
        name: "Disconnect",
      });
      await user.click(disconnect);
      await confirmDisconnect(view, user);
      await waitFor(() => expect(writes).toEqual([`disconnect ${key}`]));
      const connect = await within(row).findByRole("button", {
        name: /^Connect/,
      });
      expect(connect).toBeTruthy();
      expect(within(row).queryByRole("button", { name: "Disconnect" })).toBe(
        null,
      );
      expect(row.textContent).not.toContain("Connected.");
      expect(row.textContent).toContain(
        edition === "personal"
          ? "so your Bots can use it."
          : "Connect your own account to try this connector.",
      );
      // Nothing refused. (The team edition's page reads more than this file serves, so the
      // whole page's alerts would also name those.)
      expect(within(row).queryByRole("alert")).toBeNull();
      expect(view.queryByText(/Couldn't disconnect/)).toBeNull();
    },
  );

  test("says what is still standing where the app couldn't be asked to end it", async () => {
    disconnectAnswer = "not-asked";
    const { view, user } = draw("fireflies", "personal");
    const row = await accountRow(view);
    await user.click(
      await within(row).findByRole("button", { name: "Disconnect" }),
    );
    await confirmDisconnect(view, user);
    await within(row).findByText(
      disconnectedHere("Fireflies.ai", "Fireflies.ai"),
    );
    expect(within(row).getByRole("button", { name: /^Connect/ })).toBeTruthy();
  });

  test("a disconnect the server refused says so, and the account stays connected", async () => {
    disconnectAnswer = "fails";
    const { view, user } = draw("fireflies", "personal");
    const row = await accountRow(view);
    await user.click(
      await within(row).findByRole("button", { name: "Disconnect" }),
    );
    const asked = await confirmDisconnect(view, user);
    // Said in the dialog that asked, which stays open so they can try again.
    const alert = await within(asked).findByRole("alert");
    expect(alert.textContent).toContain("Couldn't disconnect this account.");
    expect(view.getByRole("dialog")).toBe(asked);
    // Said once: not again on the page behind the dialog.
    expect(view.getAllByRole("alert", { hidden: true })).toHaveLength(1);
    await user.click(within(asked).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(row.textContent).toContain("Connected.");
    expect(
      within(row).getByRole("button", { name: "Disconnect" }),
    ).toBeTruthy();
  });

  test("a sign-in the vendor withdrew offers Reconnect, and Disconnect beside it", async () => {
    rows = [{ serverId: "fireflies", revoked: true, scope: "" }];
    const { view, user } = draw("fireflies", "personal");
    const row = await accountRow(view);
    await within(row).findByText(
      "Your Fireflies.ai account needs reconnecting.",
    );
    expect(within(row).getByRole("button", { name: "Reconnect" })).toBeTruthy();
    await user.click(within(row).getByRole("button", { name: "Disconnect" }));
    await confirmDisconnect(view, user);
    await waitFor(() => expect(writes).toEqual(["disconnect fireflies"]));
    await within(row).findByRole("button", { name: /^Connect/ });
  });

  test("an app not connected has no Disconnect, only Connect", async () => {
    rows = [];
    const { view } = draw("fireflies", "personal");
    const row = await accountRow(view);
    await within(row).findByRole("button", { name: /^Connect/ });
    expect(within(row).queryByRole("button", { name: "Disconnect" })).toBe(
      null,
    );
  });
});
