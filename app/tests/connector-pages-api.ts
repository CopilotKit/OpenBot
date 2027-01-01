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
 * Bot whose Plugins page lists Notion, Gmail to allow, Linear to connect and Salesforce to request.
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

export const CONNECTOR_DEPLOYMENT: AppsFixture = {
  catalogue: [
    {
      key: "notion",
      title: "Notion",
      vendor: "Notion",
      summary: "Pages and databases.",
      auth: "user-oauth",
    },
  ],
  servers: [NOTION_APP],
  botsMayCallBack: true,
  redirectUri: null,
};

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
  if (path.startsWith(botAppsPath("b1")))
    return botAppsResponse([
      appAccess({ key: "notion", displayName: "Notion", granted: true }),
      appAccess({
        key: "composio-gmail",
        displayName: "Gmail",
        granted: false,
        state: "owner_grantable",
      }),
      appAccess({
        key: "linear",
        displayName: "Linear",
        granted: false,
        state: "not_connected",
      }),
      appAccess({
        key: "salesforce",
        displayName: "Salesforce",
        granted: false,
        state: "disabled",
        requestKind: "enable",
      }),
    ]);
  if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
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
