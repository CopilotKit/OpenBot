import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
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
import { cleanup, render, within } from "@testing-library/react";
import { AppsSections, SkillsSections } from "@/components/bot-profile/access";
import type { AgentProfile } from "@/lib/agents/queries";
import type { AppAccess } from "@/lib/app-access/queries";
import { meResponse } from "./accounts-api";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import { appAccess } from "./app-access-fixture";
import {
  botAppsPath,
  botAppsResponse,
  botGrantsPath,
  botGrantsResponse,
} from "./bot-grants-api";
import { answerBotsList, botPath, botResponse } from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/**
 * The Granted section of a Bot's page, which used to list what a Bot holds and say nothing about
 * whether the person reading could use any of it.
 *
 * Each app is named by its own name — never "Composio Gmail" — and says what it is for the person
 * looking, with the one move they have. An admin keeps the way to the Bot's grants for each
 * app; nobody gets anybody else's connection state, because the read answers for the asker alone.
 */

// An origin, as the app has: at about:blank a shipped mark's path can't resolve, and fails to load.
beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.test/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id: "expenses",
  name: "Expenses",
  title: "Finance",
  roleDescription: "Receipts.",
  avatarSeed: "e",
  visibility: "public",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: false,
  mine: false,
};

const tool = (ref: string, toolName: string) => ({
  ref,
  toolName,
  description: "",
  inputSchema: {},
});

/**
 * The server for this Bot's page. Apps are locked down unless `open` says they are open: every test
 * here that pins Request access or an admin's sentence pins it locked down. `mine` is whether the
 * Bot is the person's own, as getBot says.
 */
function serving(options: {
  role?: "admin" | "user";
  apps?: AppAccess[] | "fail";
  tools?: ReturnType<typeof tool>[];
  open?: boolean;
  mine?: boolean;
}) {
  const { role = "user", apps = [], tools = [] } = options;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === APPS_SETTING_PATH)
      return appsSettingResponse(options.open !== true);
    if (url === botPath("expenses"))
      return botResponse({ ...BOT, mine: options.mine ?? false });
    if (url.startsWith(botAppsPath("expenses")))
      return apps === "fail"
        ? Response.json({ error: "nope" }, { status: 500 })
        : botAppsResponse(apps);
    if (url.startsWith(botGrantsPath("expenses")))
      return botGrantsResponse({ tools });
    if (url.includes("/handoff"))
      return Response.json({
        handoff: {
          enabled: false,
          canGrant: false,
          reachable: [],
          grantable: false,
        },
      });
    const bots = answerBotsList(url, init, { visible: [] });
    if (bots) return bots;
    return meResponse({
      user: { id: "me", role, email: "me@example.test", name: "Me" },
    });
  }) as unknown as typeof fetch;
}

function draw(bot: AgentProfile = BOT) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => (
      <>
        <AppsSections agent={bot} />
        <SkillsSections agent={bot} />
      </>
    ),
  });
  const grants = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins/$key/bots/$agentId",
    component: () => null,
  });
  const settings = createRoute({
    getParentRoute: () => root,
    path: "/connections/$key",
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([page, grants, settings]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const row = async (view: ReturnType<typeof draw>, key: string) => {
  await view.findByText("Connectors it can use");
  const found = await view.findByText((_, element) =>
    Boolean(element?.getAttribute("data-app") === key),
  );
  return within(found);
};

test("each app is named by its own name and says it is ready, with its tools", async () => {
  serving({
    apps: [appAccess()],
    tools: [
      tool(
        "composio-gmail/GMAIL_SEND_EMAIL",
        "mcp__composio-gmail__GMAIL_SEND_EMAIL",
      ),
      tool(
        "composio-gmail/GMAIL_FETCH_EMAILS",
        "mcp__composio-gmail__GMAIL_FETCH_EMAILS",
      ),
    ],
  });
  const view = draw();
  const gmail = await row(view, "composio-gmail");
  expect(gmail.getByText("Gmail")).toBeTruthy();
  expect(gmail.getByText(/^Ready to use\./)).toBeTruthy();
  expect(gmail.getByText("2 tools")).toBeTruthy();
  expect(view.queryByText(/Composio Gmail/)).toBeNull();
  expect(gmail.queryByRole("button")).toBeNull();
});

/*
 * A PLUG WHERE GMAIL'S MARK BELONGED. The server keeps no logo for this app, and the row handed
 * PluginLogo the logo alone, with no key or name, so the mark the app ships for Gmail was never
 * found. Each row finds it by the app's key.
 */
test("an app the server has no logo for shows the mark the app ships for it", async () => {
  serving({ apps: [appAccess()] });
  const view = draw();
  await row(view, "composio-gmail");
  const mark = view.container.querySelector(
    '[data-app="composio-gmail"] [data-slot=item-media] img',
  );
  expect(mark?.getAttribute("src")).toEndWith("/brands/gmail.svg");
});

test("an app this person has not connected says so and offers Connect", async () => {
  serving({ apps: [appAccess({ state: "not_connected" })] });
  const gmail = await row(draw(), "composio-gmail");
  expect(
    gmail.getByText("You haven't connected your Gmail account yet."),
  ).toBeTruthy();
  expect(gmail.getByRole("button", { name: "Connect Gmail" })).toBeTruthy();
});

test("apps locked down: an app only an admin can fix offers Request access, and a pending one reads Requested", async () => {
  serving({
    apps: [
      appAccess({
        key: "composio-slack",
        displayName: "Slack",
        state: "shared_not_connected",
        account: "shared",
        requestKind: "connect_shared",
      }),
      appAccess({
        key: "notion",
        displayName: "Notion",
        source: "catalogue",
        state: "disabled",
        requestKind: "enable",
        request: {
          id: "req_1",
          kind: "enable",
          createdAt: "2026-10-20T10:00:00.000Z",
        },
      }),
    ],
  });
  const view = draw();
  const slack = await row(view, "composio-slack");
  expect(
    slack.getByText(
      "Your organization's Slack account isn't connected yet. Only an admin can connect it.",
    ),
  ).toBeTruthy();
  expect(
    slack.getByRole("button", { name: "Request access to Slack" }),
  ).toBeTruthy();
  const notion = await row(view, "notion");
  expect(
    notion.getByText(
      "Notion isn't turned on yet. Only an admin can turn it on.",
    ),
  ).toBeTruthy();
  expect(notion.getByText("Requested")).toBeTruthy();
  expect(
    notion.getByRole("button", { name: "Withdraw request for Notion" }),
  ).toBeTruthy();
});

test("apps open: on the owner's own Bot, an app nobody has added offers Connect and give it, never Request access", async () => {
  const notAdded = appAccess({
    key: "notion",
    displayName: "Notion",
    source: "catalogue",
    state: "disabled",
    unavailable: "absent",
    requestKind: "enable",
  });
  serving({ apps: [notAdded], open: true, mine: true });
  const view = draw({ ...BOT, mine: true, canManage: true });
  const notion = await row(view, "notion");
  expect(
    await notion.findByRole("button", {
      name: "Connect Notion and give it to Expenses",
    }),
  ).toBeTruthy();
  expect(notion.getByText("Notion isn't connected yet.")).toBeTruthy();
  expect(notion.queryByRole("button", { name: /Request access/ })).toBeNull();
});

test("apps open: on somebody else's Bot, the person is told only its owner or an admin can give it, asks with Request access, and may connect their own account", async () => {
  serving({
    apps: [
      appAccess({
        key: "notion",
        displayName: "Notion",
        source: "catalogue",
        state: "disabled",
        unavailable: "absent",
        requestKind: "enable",
      }),
    ],
    open: true,
  });
  const view = draw();
  const notion = await row(view, "notion");
  expect(
    await notion.findByRole("button", { name: "Connect Notion" }),
  ).toBeTruthy();
  expect(
    notion.getByText(
      "Only this Bot's owner or an admin can give it Notion. Request access to ask for it. You can connect your own account now too.",
    ),
  ).toBeTruthy();
  expect(
    notion.getByRole("button", { name: "Request access to Notion" }),
  ).toBeTruthy();
});

test("a Bot with no apps: open, nobody is told to ask an admin; locked down, they are", async () => {
  serving({ apps: [], open: true, mine: true });
  const mineOpen = draw({ ...BOT, mine: true });
  expect(
    await mineOpen.findByText(
      "Give it one under Your connectors. Until then this Bot can only talk with you.",
    ),
  ).toBeTruthy();
  cleanup();

  serving({ apps: [], open: true });
  const theirsOpen = draw();
  expect(
    await theirsOpen.findByText(
      "Its owner can give it some. Until then this Bot can only talk with you.",
    ),
  ).toBeTruthy();
  cleanup();

  serving({ apps: [] });
  const theirsLocked = draw();
  expect(
    await theirsLocked.findByText(
      "An admin has to give it some. Until then this Bot can only talk with you.",
    ),
  ).toBeTruthy();
});

test("an admin keeps the way to this Bot's grants on each app, beside the action", async () => {
  serving({ role: "admin", apps: [appAccess({ state: "not_connected" })] });
  const gmail = await row(draw(), "composio-gmail");
  const manage = gmail.getByRole("button", {
    name: "Manage Gmail on this Bot",
  });
  expect(manage.getAttribute("href")).toBe(
    "/admin/plugins/composio-gmail/bots/expenses",
  );
  expect(gmail.getByRole("button", { name: "Connect Gmail" })).toBeTruthy();
});

test("an app's sentence is never cut short, so who can fix it stays on screen at a phone's width", async () => {
  serving({
    apps: [
      appAccess({
        state: "disabled",
        unavailable: "directory_unavailable",
        requestKind: "enable",
      }),
    ],
  });
  const gmail = await row(draw(), "composio-gmail");
  const sentence = gmail.getByText(
    "Connecting Gmail isn't available on this OpenBot yet.",
  );
  expect(sentence.className).toContain("line-clamp-none");
  expect(sentence.className).not.toContain("line-clamp-2");
});

test("on somebody else's Team Bot, an app on its owner's account says so, and an owner's reconnection offers nothing", async () => {
  serving({
    apps: [
      appAccess({ accountHolder: "owner" }),
      appAccess({
        key: "notion",
        displayName: "Notion",
        source: "catalogue",
        connect: "oauth",
        state: "reconnect",
        accountHolder: "owner",
      }),
    ],
  });
  const view = draw();
  const gmail = await row(view, "composio-gmail");
  expect(
    gmail.getByText(
      /^Ready to use\. This Bot uses its owner's Gmail account\./,
    ),
  ).toBeTruthy();
  const notion = await row(view, "notion");
  expect(
    notion.getByText(
      "This Bot uses its owner's Notion account, which needs reconnecting. Only the Bot's owner can reconnect it.",
    ),
  ).toBeTruthy();
  expect(notion.queryByRole("button")).toBeNull();
});

test("a person who is not an admin gets no way to the grants", async () => {
  serving({ apps: [appAccess()] });
  const gmail = await row(draw(), "composio-gmail");
  expect(gmail.queryByRole("button", { name: /Manage/ })).toBeNull();
});

test("when the states cannot be read, the apps are still listed and the failure is said", async () => {
  serving({
    apps: "fail",
    tools: [
      tool("google-drive/search_files", "mcp__google-drive__search_files"),
    ],
  });
  const view = draw();
  expect((await view.findByRole("alert")).textContent).toContain(
    "Couldn't check whether these connectors are ready for you. Try again in a moment.",
  );
  expect(await view.findByText("Google Drive")).toBeTruthy();
});

test("Routines' tools are listed as commands, like every other app's, not as what was done", async () => {
  serving({
    tools: [
      "complete_goal",
      "create_goal",
      "create_routine",
      "create_trigger",
    ].map((name) => tool(`routines/${name}`, `mcp__routines__${name}`)),
  });
  const view = draw();
  expect(
    await view.findByText(
      "Complete goal, Create goal, Create routine, Create trigger",
    ),
  ).toBeTruthy();
  expect(view.queryByText(/Created a goal|Marked a goal complete/)).toBeNull();
});
