import type { AgentProfile } from "@/lib/agents/queries";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import { appAccess } from "./app-access-fixture";
import {
  APPS_PATH,
  type AppsFixture,
  answerAppsApi,
  appBody,
} from "./apps-api";
import {
  botAppResponse,
  botAppsPath,
  botAppsResponse,
  GIVEABLE_APPS_PATH,
  giveableAppsResponse,
} from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import {
  connectionBody,
  connectionsCall,
  MY_CONNECTIONS_PATH,
} from "./connections-api";

/*
 * One person's connectors as the server answers them, for a connector's pages in the new design
 * (connector-pages-redesign.test.tsx, and connector-pages-layout.fixture.tsx in a browser): Notion
 * connected to Avery's work account and given to two Bots (one of Avery's, one an admin gave), and a
 * Bot whose Plugins page lists Notion, then under Add connector Gmail to allow, Linear to connect and
 * Salesforce to request: the organization's connectors it wasn't given, each read on its own.
 */

const NativeResponse = globalThis.Response;

const NOTION_APP = {
  id: "notion",
  title: "Notion",
  provenance: "first-party",
  tools: [
    { name: "search", effect: "read" as const, grantedTo: ["b1"] },
    { name: "create_page", effect: "write" as const, grantedTo: ["b1"] },
  ],
};

/*
 * The organization's connectors: Notion and Gmail added, Linear added and waiting on Avery's account,
 * and Salesforce in the catalogue with nobody having turned it on.
 */
export const CONNECTOR_DEPLOYMENT: AppsFixture = {
  catalogue: [
    {
      key: "notion",
      title: "Notion",
      vendor: "Notion",
      summary: "Pages and databases.",
      auth: "user-oauth",
    },
    {
      key: "linear",
      title: "Linear",
      vendor: "Linear",
      summary: "Issues and projects.",
      auth: "user-oauth",
    },
    {
      key: "salesforce",
      title: "Salesforce",
      vendor: "Salesforce",
      summary: "Accounts and opportunities.",
      auth: "user-oauth",
    },
  ],
  servers: [
    NOTION_APP,
    { id: "composio-gmail", title: "Gmail", provenance: "composio", tools: [] },
    { id: "linear", title: "Linear", provenance: "first-party", tools: [] },
  ],
  botsMayCallBack: true,
  redirectUri: null,
};

/** Each connector as it stands for Avery on Research: Notion given, the rest each a step away. */
const B1_APPS = [
  appAccess({ key: "notion", displayName: "Notion", granted: true }),
  // The apps OpenBot runs itself, every Bot's already: no logo from the server, on purpose.
  ...[
    { key: "routines", displayName: "Routines" },
    { key: "openbot-settings", displayName: "OpenBot settings" },
  ].map((own) =>
    appAccess({
      ...own,
      source: "catalogue",
      account: "deployment",
      granted: true,
    }),
  ),
  appAccess({
    key: "composio-gmail",
    displayName: "Gmail",
    granted: false,
    state: "owner_grantable",
  }),
  appAccess({
    key: "linear",
    displayName: "Linear",
    source: "catalogue",
    granted: false,
    state: "not_connected",
  }),
  appAccess({
    key: "salesforce",
    displayName: "Salesforce",
    source: "catalogue",
    granted: false,
    state: "disabled",
    unavailable: "absent",
    requestKind: "enable",
    restrictedBy: "app_not_approved",
  }),
];

export function connectorBot(overrides: Partial<AgentProfile>): AgentProfile {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    id: "b1",
    name: "Research",
    title: "",
    roleDescription: "",
    avatarSeed: "r",
    visibility: "private",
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
    canManage: true,
    mine: true,
    ...overrides,
  };
}

export const CONNECTOR_BOTS = [
  connectorBot({ id: "b1", name: "Research" }),
  connectorBot({ id: "b2", name: "Drafts", avatarSeed: "d" }),
  connectorBot({ id: "b3", name: "Team helper", avatarSeed: "t", mine: false }),
];

/**
 * What the server answers for these pages, or undefined for anything else. `custom` is the id a new
 * custom connector is given.
 */
export function answerConnectorPages(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): Response | undefined {
  const path = new URL(
    input instanceof Request ? input.url : String(input),
    "http://openbot.invalid",
  ).pathname;
  const method = (init?.method ?? "GET").toUpperCase();
  if (path === MY_CONNECTIONS_PATH)
    return NativeResponse.json({
      connections: [
        {
          ...connectionBody({ serverId: "notion", scope: "read" }),
          accountName: "avery@northstar.example",
          botIds: ["b1", "b3"],
        },
      ],
      nextCursor: null,
    });
  if (connectionsCall(input, init)?.operation === "disconnect")
    return NativeResponse.json({ revocationRequested: true });
  if (method === "POST" && path.endsWith("/give"))
    return NativeResponse.json({ given: [] });
  if (method === "POST" && path.endsWith("/take-back"))
    return NativeResponse.json({ takenBack: [] });
  if (path.startsWith(GIVEABLE_APPS_PATH))
    return giveableAppsResponse([
      { key: "notion", displayName: "Notion", logo: null, account: "personal" },
    ]);
  // A Bot's apps are only the ones it was given, as the server lists them (listBotApps).
  if (path === botAppsPath("b1"))
    return botAppsResponse(B1_APPS.filter((app) => app.granted));
  // Any app as it stands on the Bot, given or not (getBotApp), by its id.
  if (path.startsWith(`${botAppsPath("b1")}/`)) {
    const key = decodeURIComponent(path.slice(botAppsPath("b1").length + 1));
    const app = B1_APPS.find((one) => one.key === key);
    return app
      ? botAppResponse(app)
      : NativeResponse.json({ detail: "No such app." }, { status: 404 });
  }
  if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
  // One Bot (getBot), whose name a give's button says.
  const bot = CONNECTOR_BOTS.find(
    (one) => path === `/api/v2/organizations/default/bots/${one.id}`,
  );
  if (bot && method === "GET") return NativeResponse.json({ bot });
  if (path === APPS_PATH && method === "POST") {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return NativeResponse.json(
      appBody({
        id: "figma",
        title: String(body.title),
        url: String(body.url),
        provenance: "custom",
        signIn: false,
      }),
      { status: 201 },
    );
  }
  return (
    answerBotsList(input, init, { visible: CONNECTOR_BOTS }) ??
    answerAppsApi(input, init, CONNECTOR_DEPLOYMENT)
  );
}
