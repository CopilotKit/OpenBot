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
import { cleanup, render, waitFor } from "@testing-library/react";
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import type { AgentProfile } from "@/lib/agents/queries";
import type { AppAccess } from "@/lib/app-access/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { PREFERENCES_PATH } from "./accounts-api";
import {
  botAppsPath,
  botAppsResponse,
  botGrantsPath,
  botGrantsResponse,
} from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import {
  CHECK_IN_ITEMS_PATH,
  CHECK_INS_PATH,
  ORGANIZATION_PATH,
  pathOf,
} from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * EVERY SCREEN NAMES A BOT'S APPS THE WAY ITS APPS PAGE DOES.
 *
 * Found in the end-to-end test of Proactivity 2 (2026-12-10): a Bot's Proactivity tab, under What it
 * watches, said its apps were "Composio Gmail, Openbot Settings". It put the grants' keys in words on
 * its own, while the Bot's Apps page drew "Gmail" and "OpenBot settings" from the server. The broker
 * is never named to a person, and OpenBot is spelled one way.
 *
 * The Bot holds what a real one holds on a team deployment: Gmail brokered by Composio
 * (`composio-gmail`), OpenBot's own settings tools (`openbot-settings`), and a custom MCP server added
 * by its address (`acme-crm`, "Acme CRM"). The fake of OpenBot's API answers at the fetch boundary in
 * the API's own shapes (`bot-grants-api.ts`), the Bot's apps as the server names them.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  queryClient.clear();
});

const BOT = "inbox";
const AGENT = {
  id: BOT,
  name: "Inbox Bot",
  endpoint: null,
  mine: true,
} as AgentProfile;
const PAUSE_PATH = `${ORGANIZATION_PATH}/bots/${BOT}/check-in-pause`;
const NOTE_PATH = `${ORGANIZATION_PATH}/bots/${BOT}/check-in-note`;
const CHIEF_OF_STAFF_PATH = `${ORGANIZATION_PATH}/people/me/chief-of-staff`;
const now = new Date().toISOString();

/** What the Bot holds: an action on each app, as its grants list them. */
const HELD = {
  tools: [
    { ref: "composio-gmail/GMAIL_FETCH_EMAILS" },
    { ref: "composio-gmail/GMAIL_CREATE_EMAIL_DRAFT" },
    { ref: "openbot-settings/how_do_i" },
    { ref: "openbot-settings/get_my_settings" },
    { ref: "acme-crm/list_deals" },
  ],
};

function app(key: string, displayName: string): AppAccess {
  return {
    key,
    displayName,
    logo: null,
    source: key.startsWith("composio-") ? "directory" : "catalogue",
    account: "personal",
    connect: null,
    state: "ready",
    unavailable: null,
    cannotConnect: null,
    accountHolder: null,
    asksFirst: false,
    granted: true,
    ownerGrants: "any",
    givenByOwner: false,
    needsConnect: false,
    connectedAt: null,
    requestKind: null,
    request: null,
    restrictedBy: null,
  } as AppAccess;
}

/** The Bot's apps as the server names them. */
const NAMED = [
  app("acme-crm", "Acme CRM"),
  app("composio-gmail", "Gmail"),
  app("openbot-settings", "OpenBot settings"),
];

/** Whether the server's read of the Bot's apps answers, or fails and leaves the grants alone. */
let appsAnswer = true;

function serving() {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    const listed = answerBotsList(input, init, {
      visible: [{ id: BOT, name: "Inbox Bot", mine: true }],
    });
    if (listed) return listed;
    if (path === botGrantsPath(BOT)) return botGrantsResponse(HELD);
    if (path === botAppsPath(BOT))
      return appsAnswer
        ? botAppsResponse(NAMED)
        : Response.json({ detail: "unavailable" }, { status: 503 });
    if (path === CHECK_INS_PATH)
      return Response.json({
        checkIns: [
          {
            id: "check-1",
            botId: BOT,
            conversationId: "own-inbox",
            subject: "",
            focus: "",
            enabled: true,
            intervalMinutes: 60,
            sourceLink: null,
            nextRunAt: now,
            lastRunAt: null,
            lastStatus: "idle",
            lastError: null,
            lastRun: null,
            followsChiefOfStaff: false,
            createdAt: now,
            updatedAt: now,
          },
        ],
        allowed: true,
        nextCursor: null,
      });
    if (path === CHECK_IN_ITEMS_PATH)
      return Response.json({ checkInItems: [], nextCursor: null });
    if (path === PREFERENCES_PATH)
      return Response.json({ proactive: "on", skin: "openbot" });
    if (path === CHIEF_OF_STAFF_PATH)
      return Response.json({ chiefOfStaff: null, off: null });
    if (path === NOTE_PATH)
      return Response.json({
        checkInNote: {
          botId: BOT,
          content: "",
          updatedAt: null,
          writtenAt: null,
        },
      });
    if (path === PAUSE_PATH) return Response.json({ pause: null });
    if (path.endsWith("/event-wake-ups"))
      return Response.json({ eventWakeUps: [], nextCursor: null });
    return Response.json({ detail: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  queryClient.clear();
  appsAnswer = true;
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    eventWakeUps: false,
  });
});

async function draw(node: React.ReactNode) {
  const root = createRootRoute({ component: Outlet });
  const page = (path: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: () => root, path, component });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [`/bots/${BOT}/here`] }),
    routeTree: root.addChildren([
      page("/bots/$agentId/here", () => node),
      page("/bots/$agentId/apps", () => null),
      page("/bots/$agentId", () => null),
    ]),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** Every way an app's name has gone wrong on a screen. */
function misnamed(text: string): string[] {
  return [
    /Composio/i.test(text) ? "names the broker" : null,
    /Openbot|openbot-settings/.test(text) ? "spells OpenBot wrong" : null,
    /composio-|acme-crm|GMAIL_/.test(text) ? "shows a key" : null,
  ].filter((why): why is string => why !== null);
}

/** The Apps row under What it watches: its summary of the apps the Bot reads. */
async function appsRow(view: ReturnType<typeof render>) {
  const title = await view.findByText("Connectors");
  const row = title.closest("a");
  if (!row) throw new Error("The Apps row is not a link.");
  return row;
}

test("the Proactivity tab names a Bot's apps as its Apps page does", async () => {
  serving();
  const view = await draw(<ProactivityTab agent={AGENT} />);
  const row = await appsRow(view);
  await waitFor(() =>
    expect(row.textContent).toContain("Gmail, OpenBot settings, Acme CRM"),
  );
  expect(misnamed(row.textContent ?? "")).toEqual([]);
});

test("with the apps read unanswered, the tab still never names the broker or shows a key", async () => {
  appsAnswer = false;
  serving();
  const view = await draw(<ProactivityTab agent={AGENT} />);
  const row = await appsRow(view);
  await waitFor(() => expect(row.textContent).toContain("Gmail"));
  expect(row.textContent).toContain("OpenBot settings");
  expect(misnamed(row.textContent ?? "")).toEqual([]);
});
