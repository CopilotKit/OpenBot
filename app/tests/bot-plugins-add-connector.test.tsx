import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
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
import type { ReactNode } from "react";
import { BotPluginsSections } from "@/components/bot-settings/bot-plugins";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import { SidePanelProvider } from "@/components/redesign-shell/side-panel/side-panel";
import type { AgentProfile } from "@/lib/agents/queries";
import type { AppAccess } from "@/lib/app-access/queries";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import { appAccess } from "./app-access-fixture";
import { answerAppsApi } from "./apps-api";
import {
  botAppPath,
  botAppResponse,
  botAppsPath,
  botAppsResponse,
} from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import { CONNECTOR_BOTS } from "./connector-pages-api";
import { connectionBody, MY_CONNECTIONS_PATH } from "./connections-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A BOT'S PLUGINS PAGE OFFERS THE ORGANIZATION'S CONNECTORS IT DOESN'T HAVE, each with its next step.
 *
 * The regression: the page drew "Add connector" from the Bot's own apps (listBotApps), which the
 * server answers with only the apps the Bot was given, so the section never showed. Its test passed
 * only because its stand-in server listed apps the Bot wasn't given. Here the stand-in answers as the
 * server does: the Bot's apps are what it holds, and any app is read on its own (getBotApp).
 *
 * Drafts doesn't have Notion. Notion's step follows from the server's answer for Avery on Drafts:
 * Allow access where Avery may give it and has an account, Connect account where she has none, and
 * Request access where the organization only lets approved connectors on. Allow access gives Drafts
 * Notion through the real write, and Notion moves up under the Bot's name.
 */

/** The Response a real `fetch` returns, read before happy-dom is registered. */
const NativeResponse = globalThis.Response;

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
beforeEach(() => {
  document.documentElement.dataset.redesign = "";
  queryClient.clear();
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "u1",
    email: "avery@northstar.example",
    name: "Avery",
    role: "member",
  } as never);
});
afterEach(() => {
  global.fetch = originalFetch;
  delete document.documentElement.dataset.redesign;
});

const DRAFTS = CONNECTOR_BOTS[1] as AgentProfile;

const NOTION = {
  key: "notion",
  displayName: "Notion",
  source: "catalogue" as const,
  granted: false,
};

/** The organization: Notion added, and Avery's Bot Drafts without it. */
const DEPLOYMENT = {
  catalogue: [
    {
      key: "notion",
      title: "Notion",
      vendor: "Notion",
      auth: "user-oauth" as const,
    },
  ],
  servers: [
    {
      id: "notion",
      title: "Notion",
      provenance: "first-party",
      tools: [{ name: "search", effect: "read" as const, grantedTo: [] }],
    },
  ],
};

/**
 * The server, for Notion standing as `notion` for Avery on Drafts until something gives it. Returns
 * every write sent, as `METHOD path`.
 */
function serving(notion: AppAccess, connected: boolean): string[] {
  const writes: string[] = [];
  let given = false;
  const held = () =>
    appAccess({ ...NOTION, granted: true, state: "ready", givenByOwner: true });
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://openbot.invalid").pathname;
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET" && !path.endsWith("/bots/read"))
      writes.push(`${method} ${path}`);
    if (method === "POST" && path === `${botAppPath("b2", "notion")}/give`) {
      given = true;
      return NativeResponse.json({ given: ["notion/search"] });
    }
    if (path === MY_CONNECTIONS_PATH)
      return NativeResponse.json({
        connections: connected
          ? [
              {
                ...connectionBody({ serverId: "notion", scope: "read" }),
                accountName: "avery@northstar.example",
                botIds: [],
              },
            ]
          : [],
        nextCursor: null,
      });
    // What Drafts was given, and no more (listBotApps).
    if (path === botAppsPath("b2"))
      return botAppsResponse(given ? [held()] : []);
    if (path === botAppPath("b2", "notion"))
      return botAppResponse(given ? held() : notion);
    if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
    // The Bot itself (getBot), whose name the give's button says.
    if (path === "/api/v2/organizations/default/bots/b2")
      return NativeResponse.json({ bot: DRAFTS });
    return (
      answerBotsList(input, init, { visible: CONNECTOR_BOTS }) ??
      answerAppsApi(input, init, DEPLOYMENT) ??
      NativeResponse.json({ detail: "Not found." }, { status: 404 })
    );
  }) as typeof fetch;
  return writes;
}

function draw() {
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <Outlet />
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const page = (path: string, component: () => ReactNode) =>
    createRoute({ getParentRoute: () => root, path, component });
  const router = createRouter({
    routeTree: root.addChildren([
      page("/here", () => <BotPluginsSections agent={DRAFTS} />),
      page("/connections/$key", () => null),
    ]),
    history: createMemoryHistory({ initialEntries: ["/here"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const notionRow = () =>
  document.querySelector('[data-add-connector="notion"]') as HTMLElement | null;
const notionStep = () =>
  notionRow()?.querySelector("[data-next-step]")?.textContent ?? null;

test("the organization allows Notion and Avery has an account: Allow access gives it to Drafts, and Notion moves up", async () => {
  const writes = serving(
    appAccess({ ...NOTION, state: "owner_grantable" }),
    true,
  );
  const view = draw();
  await waitFor(() => expect(notionStep()).toBe("Allow access"));
  // Its mark sits in the one connector tile, so its name starts where every other row's does.
  expect(notionRow()?.querySelector("[data-connector-tile]")).toBeTruthy();
  // Nothing under the Bot's name yet.
  expect(view.queryByRole("link", { name: /Notion/ })).toBeNull();

  const person = userEvent.setup({ document });
  await person.click(
    await within(notionRow() as HTMLElement).findByRole("button", {
      name: "Let Drafts use Notion",
    }),
  );
  await waitFor(() =>
    expect(writes).toContain(`POST ${botAppPath("b2", "notion")}/give`),
  );
  // Notion is now the Bot's: under its name, with the connector's page behind it, and not offered.
  const used = await view.findByRole("link", { name: /Notion/ });
  expect(used.getAttribute("href")).toBe("/connections/notion");
  await waitFor(() => expect(notionRow()).toBeNull());
});

test("Avery has no Notion account: the step is Connect account", async () => {
  const writes = serving(
    appAccess({ ...NOTION, state: "owner_grantable", needsConnect: true }),
    false,
  );
  draw();
  await waitFor(() => expect(notionStep()).toBe("Connect account"));
  expect(
    await within(notionRow() as HTMLElement).findByRole("button", {
      name: "Let Drafts use Notion after you connect it",
    }),
  ).toBeTruthy();
  expect(writes).toEqual([]);
});

test("the organization only allows approved connectors: the step is Request access", async () => {
  serving(
    appAccess({
      ...NOTION,
      state: "disabled",
      unavailable: "absent",
      requestKind: "enable",
      restrictedBy: "app_not_approved",
    }),
    true,
  );
  draw();
  await waitFor(() => expect(notionStep()).toBe("Request access"));
  expect(
    within(notionRow() as HTMLElement).getByRole("button", {
      name: /Request access/,
    }),
  ).toBeTruthy();
});
