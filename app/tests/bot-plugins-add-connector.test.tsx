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
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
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
  GIVEABLE_APPS_PATH,
  giveableAppsResponse,
} from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import { connectionBody, MY_CONNECTIONS_PATH } from "./connections-api";
import { CONNECTOR_BOTS } from "./connector-pages-api";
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

// A wide window, so the connector's page opens beside the list, as on a desktop.
beforeAll(() => GlobalRegistrator.register({ width: 1440, height: 900 }));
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
function serving(
  notion: AppAccess,
  connected: boolean,
  startGiven = false,
): string[] {
  const writes: string[] = [];
  let given = startGiven;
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
    if (
      method === "POST" &&
      path === `${botAppPath("b2", "notion")}/take-back`
    ) {
      given = false;
      return NativeResponse.json({ takenBack: ["notion/search"] });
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
    // What Avery could give her own Bots: her Notion, once she has an account (listGiveableApps).
    if (path.startsWith(GIVEABLE_APPS_PATH))
      return giveableAppsResponse(
        connected && notion.state === "owner_grantable"
          ? [
              {
                key: "notion",
                displayName: "Notion",
                logo: null,
                account: "personal",
              },
            ]
          : [],
      );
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
          <SidePanelHost />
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

/*
 * A ROW WITH A CHEVRON OPENS SOMETHING. The design draws each Add connector row as its mark, its
 * name, its step and a chevron, and the row opens the connector's page for the Bot (`ws:connector`),
 * where the step is taken. The rows drew the step's own button inline instead, with no chevron, so a
 * press on the row's area gave, connected or asked at once. Here: the row is one press, named by the
 * connector and its step, with the chevron and no button inside it; pressing it sends nothing and
 * opens Notion's page, which holds the one button.
 */
async function openNotion(
  view: ReturnType<typeof render>,
  step: string,
  writes: string[] = [],
) {
  await waitFor(() => expect(notionStep()).toBe(step), { timeout: 5000 });
  const row = view.getByRole("button", { name: `Notion, ${step}` });
  expect(row).toBe(notionRow() as HTMLElement);
  expect(row.querySelector(".icon-chevron-right")).toBeTruthy();
  expect(within(row).queryAllByRole("button")).toEqual([]);
  // Its mark sits in the one connector tile, so its name starts where every other row's does.
  expect(row.querySelector("[data-connector-tile]")).toBeTruthy();
  const before = [...writes];
  await userEvent.setup({ document }).click(row);
  const page = await view.findByRole(
    "complementary",
    { name: "Notion" },
    { timeout: 5000 },
  );
  expect(writes).toEqual(before);
  return page;
}

test("the organization allows Notion and Avery has an account: its row opens Notion's page, whose Allow gives it to Drafts, and Notion moves up", async () => {
  const writes = serving(
    appAccess({ ...NOTION, state: "owner_grantable" }),
    true,
  );
  const view = draw();
  // Nothing under the Bot's name yet.
  await waitFor(() => expect(notionStep()).toBe("Allow access"), {
    timeout: 5000,
  });
  expect(
    view.queryByRole("switch", { name: "Let Drafts use Notion" }),
  ).toBeNull();
  const page = await openNotion(view, "Allow access", writes);

  const person = userEvent.setup({ document });
  await person.click(
    await within(page).findByRole("button", {
      name: "Let Drafts use Notion",
    }),
  );
  await waitFor(() =>
    expect(writes).toContain(`POST ${botAppPath("b2", "notion")}/give`),
  );
  // Notion is now the Bot's: under its name with Avery's switch on, the connector's page beside it,
  // and not offered.
  const used = await view.findByRole("switch", {
    name: "Let Drafts use Notion",
  });
  await waitFor(() => expect(used.getAttribute("aria-checked")).toBe("true"));
  expect(
    view.getByRole("button", { name: "Open Notion" }).getAttribute("href"),
  ).toBe("/connections/notion");
  await waitFor(() => expect(notionRow()).toBeNull());
});

test("Avery has no Notion account: the step is Connect account", async () => {
  const writes = serving(
    appAccess({ ...NOTION, state: "owner_grantable", needsConnect: true }),
    false,
  );
  const page = await openNotion(draw(), "Connect account", writes);
  expect(
    await within(page).findByRole("button", {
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
  const page = await openNotion(draw(), "Request access");
  expect(
    await within(page).findByRole("button", { name: /Request access/ }),
  ).toBeTruthy();
});

/*
 * Today's Connectors page of a Bot has a switch for each of your connectors; the new design's Plugins
 * page dropped it (only Notion's Bot access page could still turn one off). Kept: Avery's own Notion
 * on her Drafts has its switch under the Bot's name, off takes it back through the real write and
 * the row stays where it was, and on gives it again.
 */
test("Avery's own Notion on Drafts has her switch: off takes it back and stays put, on gives it again", async () => {
  const writes = serving(
    appAccess({ ...NOTION, state: "owner_grantable" }),
    true,
    true,
  );
  const view = draw();
  const notion = await view.findByRole("switch", {
    name: "Let Drafts use Notion",
  });
  expect(notion.getAttribute("aria-checked")).toBe("true");
  // Its page is still a press away.
  expect(
    view.getByRole("button", { name: "Open Notion" }).getAttribute("href"),
  ).toBe("/connections/notion");

  const person = userEvent.setup({ document });
  await person.click(notion);
  await waitFor(() =>
    expect(writes).toContain(`POST ${botAppPath("b2", "notion")}/take-back`),
  );
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Let Drafts use Notion" })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
  // Where it was, under the Bot's name, and not offered again under Add connector.
  expect(notionRow()).toBeNull();

  await person.click(
    view.getByRole("switch", { name: "Let Drafts use Notion" }),
  );
  await waitFor(() =>
    expect(writes).toContain(`POST ${botAppPath("b2", "notion")}/give`),
  );
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Let Drafts use Notion" })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
});
