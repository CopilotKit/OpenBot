import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useSearch,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { AddConnector } from "@/components/bot-connectors/add-connector";
import { BotAdminOnly } from "@/components/bot-connectors/bot-admin-only";
import { ConnectorsTab } from "@/components/bot-connectors/connectors-tab";
import type { AgentProfile } from "@/lib/agents/queries";
import {
  getListAppsMockHandler,
  getListAppsResponseMock,
} from "@/lib/api/generated/apps/apps.msw";
import {
  getAddBotConnectorMockHandler,
  getGetBotConnectorMockHandler,
  getListBotConnectorsMockHandler,
  getUpdateBotConnectorLevelsMockHandler,
} from "@/lib/api/generated/bot-connectors/bot-connectors.msw";
import { queryClient } from "@/query-client";
import {
  type ConnectorsState,
  connectorOf,
  defaultOf,
  FORWARD,
  GMAIL,
  type Level,
  SLACK,
  summaryOf,
} from "./bot-connectors-fake";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's Connectors (Bot admin), against the API as the spec gives it: the MSW handlers Orval
 * generates beside the client, at the API's own addresses, answering from one stateful server whose
 * Gmail is the whole of Gmail's recorded catalogue (63 actions), not two made-up tools.
 *
 * What's pinned is what carries the state: a control's accessible name and level, a row's
 * aria-expanded, the address. Never the words beside them.
 */

const SEND = "GMAIL_SEND_EMAIL";

/** The one server: the Bot's connectors, and the levels it chose. */
let state: ConnectorsState;
const requests: string[] = [];
let botAdmin: boolean | undefined = true;

const appTemplate = getListAppsResponseMock().apps[0];
const app = (id: string, title: string, summary: string) => ({
  ...appTemplate,
  id,
  title,
  summary,
  logo: null,
});

const server = setupServer(
  http.get("*/api/v2/organizations/:organizationId/deployment", () =>
    HttpResponse.json({
      edition: "team",
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      ...(botAdmin === undefined ? {} : { botAdmin }),
    }),
  ),
  getListBotConnectorsMockHandler(() => ({
    connectors: state.apps.map((appId) => summaryOf(state, appId)),
    nextCursor: null,
  })),
  getGetBotConnectorMockHandler(({ params }) =>
    connectorOf(state, params.appId),
  ),
  getUpdateBotConnectorLevelsMockHandler(async ({ params, request }) => {
    const body = (await request.json()) as {
      levels: { action: string; level: Level | "default" }[];
    };
    for (const { action, level } of body.levels) {
      const key = `${params.appId}/${action}`;
      // `default` sets the level a newly added app gets, and the level is then set on this Bot.
      state.chosen[key] = level === "default" ? defaultOf(action) : level;
    }
    return connectorOf(state, params.appId);
  }),
  getAddBotConnectorMockHandler(async ({ request }) => {
    const { appId } = (await request.json()) as { appId: string };
    state.apps.push(appId);
    return connectorOf(state, appId);
  }),
  getListAppsMockHandler({
    apps: [
      app(GMAIL, "Gmail", "Email for the team"),
      app(SLACK, "Slack", "Team chat"),
    ],
    nextCursor: null,
  }),
  // What else the page around it asks for (the computer switch's capabilities) is not found.
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
server.events.on("request:start", ({ request }) => {
  const url = new URL(request.url);
  requests.push(`${request.method} ${url.pathname}`);
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  server.resetHandlers();
  requests.length = 0;
  botAdmin = true;
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id: "deal-desk",
  name: "Deal Desk",
  title: "Sales",
  roleDescription: "Quotes.",
  avatarSeed: "d",
  visibility: "public",
  endpoint: null,
  builtIn: false,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};

/** The two screens and the Bot's page, at their own addresses, as the app routes them. */
function draw(path: string) {
  const rootRoute = createRootRoute({ component: Outlet });
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/$agentId",
      component: () => <p data-testid="bot-page" />,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/$agentId/connectors",
      validateSearch: (search: Record<string, unknown>) =>
        typeof search.open === "string" ? { open: search.open } : {},
      component: function Connectors() {
        const search = useSearch({ strict: false }) as { open?: string };
        return (
          <BotAdminOnly agentId={BOT.id}>
            <ConnectorsTab agent={BOT} {...search} />
          </BotAdminOnly>
        );
      },
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/$agentId/connectors/new",
      component: () => (
        <BotAdminOnly agentId={BOT.id}>
          <AddConnector agent={BOT} />
        </BotAdminOnly>
      ),
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, router };
}

const connectorRow = (container: HTMLElement, appId: string) =>
  container.querySelector(`[data-connector="${appId}"]`) as HTMLElement;
const actionRow = (container: HTMLElement, action: string) =>
  container.querySelector(`[data-action="${action}"]`) as HTMLElement;
const counts = (container: HTMLElement, appId: string) =>
  connectorRow(container, appId).querySelector('[data-slot="connector-counts"]')
    ?.textContent ?? "";

test("a level picked from an action's menu is saved, and the row's count follows the server's answer", async () => {
  state = { apps: ["composio-gmail"], chosen: {} };
  const user = userEvent.setup({ document });
  const { view } = draw("/bots/deal-desk/connectors");

  const toggle = await waitFor(() => {
    const button = within(
      connectorRow(view.container, "composio-gmail"),
    ).getByRole("button", { expanded: false });
    return button;
  });
  const before = counts(view.container, "composio-gmail");
  await user.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");

  // Send email starts at Ask first, as every send does.
  const send = await waitFor(() => {
    const row = actionRow(view.container, SEND);
    expect(row).not.toBeNull();
    return row;
  });
  expect(send.getAttribute("data-level")).toBe("ask");
  // Its name is in words, never the API's name.
  expect(send.textContent).not.toContain(SEND);
  // Read and Write are separate groups, and sending is a write.
  expect(send.closest("[data-group]")?.getAttribute("data-group")).toBe(
    "Write",
  );

  await user.click(within(send).getByRole("button"));
  const off = await waitFor(() => {
    const item = document.querySelector(
      '[role="menuitemradio"][data-level="off"]',
    ) as HTMLElement | null;
    expect(item).not.toBeNull();
    return item as HTMLElement;
  });
  // The menu marks where it is now.
  expect(
    document
      .querySelector('[role="menuitemradio"][data-level="ask"]')
      ?.getAttribute("aria-checked"),
  ).toBe("true");
  await user.click(off);

  await waitFor(() =>
    expect(actionRow(view.container, SEND).getAttribute("data-level")).toBe(
      "off",
    ),
  );
  expect(state.chosen[`composio-gmail/${SEND}`]).toBe("off");
  expect(requests).toContain(
    "PATCH /api/v2/organizations/default/bots/deal-desk/connectors/composio-gmail/levels",
  );
  await waitFor(() =>
    expect(counts(view.container, "composio-gmail")).not.toBe(before),
  );
});

test("a Bot from before Bot admin keeps what it did until a level is set, and Reset to default sets the default", async () => {
  const DELETE = "GMAIL_DELETE_MESSAGE";
  // The Bot was given deleting mail before Bot admin, so it carries on Allowed, though deleting's
  // default is Off. Sending was never set either, and is at its default already.
  state = {
    apps: [GMAIL],
    chosen: {},
    before: { [`${GMAIL}/${DELETE}`]: "allowed" },
  };
  expect(defaultOf(DELETE)).toBe("off");
  const user = userEvent.setup({ document });
  const { view } = draw(`/bots/deal-desk/connectors?open=${GMAIL}`);

  const remove = await waitFor(() => {
    const row = actionRow(view.container, DELETE);
    expect(row).not.toBeNull();
    return row;
  });
  // Its carried-over level, not its default, marked as not set on this Bot.
  expect(remove.getAttribute("data-level")).toBe("allowed");
  expect(remove.getAttribute("data-chosen")).toBe("false");
  expect(remove.querySelector('[data-slot="carried-over"]')).not.toBeNull();

  // Sending is at its default: its menu has nothing to reset.
  await user.click(within(actionRow(view.container, SEND)).getByRole("button"));
  await waitFor(() =>
    expect(
      document.querySelector('[role="menuitemradio"][data-level="ask"]'),
    ).not.toBeNull(),
  );
  expect(document.querySelector("[data-reset]")).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(document.querySelector('[role="menuitemradio"]')).toBeNull(),
  );

  // Deleting differs from its default: Reset to default is offered, and sets it.
  await user.click(within(remove).getByRole("button"));
  const reset = await waitFor(() => {
    const item = document.querySelector("[data-reset]") as HTMLElement | null;
    expect(item).not.toBeNull();
    return item as HTMLElement;
  });
  await user.click(reset);
  await waitFor(() => {
    const row = actionRow(view.container, DELETE);
    expect(row.getAttribute("data-level")).toBe("off");
    expect(row.getAttribute("data-chosen")).toBe("true");
    expect(row.querySelector('[data-slot="carried-over"]')).toBeNull();
  });
  expect(state.chosen[`${GMAIL}/${DELETE}`]).toBe("off");
});

test("an action the admin closed for every Bot is locked at the admin's level, with no menu", async () => {
  state = { apps: ["composio-gmail"], chosen: {} };
  const { view } = draw("/bots/deal-desk/connectors?open=composio-gmail");

  const forward = await waitFor(() => {
    const row = actionRow(view.container, FORWARD);
    expect(row).not.toBeNull();
    return row;
  });
  // Opened from the address, as after Add connector.
  expect(
    within(connectorRow(view.container, "composio-gmail"))
      .getAllByRole("button")[0]
      ?.getAttribute("aria-expanded"),
  ).toBe("true");
  expect(forward.getAttribute("data-level")).toBe("off");
  expect(forward.querySelector('[data-locked="true"]')).not.toBeNull();
  expect(within(forward).queryByRole("button")).toBeNull();
});

test("outside Bot admin, Connectors and Add connector go back to the Bot's page and ask nothing of connectors", async () => {
  for (const offered of [false, undefined]) {
    state = { apps: ["composio-gmail"], chosen: {} };
    botAdmin = offered;
    for (const path of [
      "/bots/deal-desk/connectors",
      "/bots/deal-desk/connectors/new",
    ]) {
      const { view, router } = draw(path);
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/bots/deal-desk"),
      );
      expect(view.getByTestId("bot-page")).not.toBeNull();
      expect(requests.some((each) => each.includes("/connectors"))).toBe(false);
      cleanup();
      queryClient.clear();
      requests.length = 0;
    }
  }
});

test("Add connector lists only apps the Bot doesn't use, adds one, and comes back with it open", async () => {
  state = { apps: ["composio-gmail"], chosen: {} };
  const user = userEvent.setup({ document });
  const { view, router } = draw("/bots/deal-desk/connectors");

  // Add connector is the section's one way to the screen at its own address.
  const add = await waitFor(() => {
    const link = view.container.querySelector(
      'a[href="/bots/deal-desk/connectors/new"]',
    ) as HTMLElement | null;
    expect(link).not.toBeNull();
    return link as HTMLElement;
  });
  await user.click(add);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(
      "/bots/deal-desk/connectors/new",
    ),
  );
  const slack = await waitFor(() => {
    const row = view.container.querySelector(
      '[data-app="composio-slack"]',
    ) as HTMLElement | null;
    expect(row).not.toBeNull();
    return row as HTMLElement;
  });
  // Gmail is on the Bot already, so it isn't offered.
  expect(
    view.container.querySelector('[data-app="composio-gmail"]'),
  ).toBeNull();

  await user.click(within(slack).getByRole("button"));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/bots/deal-desk/connectors"),
  );
  expect(router.state.location.search).toEqual({ open: "composio-slack" });
  expect(state.apps).toEqual(["composio-gmail", "composio-slack"]);
  const row = await waitFor(() => {
    const found = connectorRow(view.container, "composio-slack");
    expect(found).not.toBeNull();
    return found;
  });
  expect(
    within(row).getAllByRole("button")[0]?.getAttribute("aria-expanded"),
  ).toBe("true");
});

test("switched off while the screen is open, a 403 BOT_ADMIN_OFF reads the gate again and the screen leaves at once", async () => {
  state = { apps: [GMAIL], chosen: {} };
  const user = userEvent.setup({ document });
  const { view, router } = draw("/bots/deal-desk/connectors");
  const toggle = await waitFor(() =>
    within(connectorRow(view.container, GMAIL)).getByRole("button", {
      expanded: false,
    }),
  );

  // The server turns Bot admin off: the next Bot admin request is refused by its code, and the
  // deployment answer now says no. The gate's own read is still fresh, so only the refusal can tell.
  botAdmin = false;
  server.use(
    http.get(
      "*/api/v2/organizations/:organizationId/bots/:botId/connectors/:appId",
      () =>
        HttpResponse.json(
          {
            type: "about:blank",
            title: "Forbidden",
            status: 403,
            code: "BOT_ADMIN_OFF",
            detail: "Something else entirely.",
          },
          {
            status: 403,
            headers: { "content-type": "application/problem+json" },
          },
        ),
    ),
  );
  await user.click(toggle);
  await waitFor(
    () => expect(router.state.location.pathname).toBe("/bots/deal-desk"),
    { timeout: 5_000 },
  );
});
