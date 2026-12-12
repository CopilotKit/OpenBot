// Small starting points. Navigate freely through the real router after opening one.
import type { AppScene } from "../../../desktop/workbench/appContract";
import { DEFAULT_SESSION } from "../session";

const view = (id: string, title: string, route: string): AppScene => ({
  kind: "app",
  id,
  title,
  group: "App",
  start: { route, host: "desktop", session: DEFAULT_SESSION },
});
export const APP_SCENES: readonly AppScene[] = [
  view("app-home", "Home", "/"),
  view("app-settings", "Settings", "/settings"),
  view("app-connections", "Connections", "/connections"),
  view("app-computer", "Computer", "/settings/computer"),
  view("app-bots", "Bots", "/bots"),
  view("app-skills", "Skills", "/skills"),
  {
    ...view("app-home-empty", "Home with no Bots", "/"),
    start: {
      route: "/",
      host: "desktop",
      session: DEFAULT_SESSION,
      agents: [],
      api: {
        "GET /api/v2/organizations/:organizationId/bots": {
          mode: "value",
          body: { bots: [], nextCursor: null },
        },
      },
    },
  },
  {
    ...view("app-signed-out", "Signed out", "/"),
    start: { route: "/", host: "desktop", session: { signedIn: false } },
  },
  sharingScene(
    "app-bot-sharing-cloud",
    "A shared Bot's Sharing, connected to OpenBot Cloud",
    {
      mode: "value",
      value: { mode: "connected", address: "https://api.open.bot" },
    },
    "https://my.open.bot",
  ),
  sharingScene(
    "app-bot-sharing-this-computer",
    "A shared Bot's Sharing, OpenBot on this computer",
    { mode: "value", value: { mode: "local", address: null } },
    "http://127.0.0.1:3000",
  ),
];

/**
 * A Bot of the person's, published to everyone in the organization, on its Sharing page: Copy link
 * is on the address the server names (`appUrl`), or says only this computer can open it.
 */
function sharingScene(
  id: string,
  title: string,
  connection: { mode: "value"; value: unknown },
  appUrl: string,
): AppScene {
  const botId = "seo-bot";
  return {
    ...view(id, title, `/bots/${botId}/sharing`),
    start: {
      route: `/bots/${botId}/sharing`,
      host: "desktop",
      session: DEFAULT_SESSION,
      answers: { "plugin:openbot-desktop|connection": connection },
      api: {
        "GET /api/v2/organizations/:organizationId/deployment": {
          mode: "value",
          body: {
            generativeUi: true,
            selfHostBanner: false,
            localEvaluation: false,
            appUrl,
          },
        },
        "GET /api/v2/organizations/:organizationId/bots/:botId": {
          mode: "value",
          body: {
            bot: {
              id: botId,
              name: "Open.Bot SEO Bot",
              title: "SEO",
              roleDescription: "Checks pages for search.",
              avatarSeed: "seo",
              visibility: "private",
              hidden: false,
              pinned: false,
              systemOwned: false,
              endpoint: null,
              hasAuth: false,
              hasCallbackToken: false,
              isolated: false,
              canManage: true,
              mine: true,
              assignedToMe: false,
              builtIn: true,
              runsOnOpenBotModel: true,
              keyFromOpenBot: false,
              isolationActive: false,
              isolationOffReason: null,
            },
          },
        },
        "GET /api/v2/organizations/:organizationId/team-bots": {
          mode: "value",
          body: {
            teamBots: [
              {
                botId,
                name: "Open.Bot SEO Bot",
                title: "SEO",
                roleDescription: "Checks pages for search.",
                mine: true,
                audience: "team",
                publishedAt: "2026-12-09T00:00:00Z",
                assigned: false,
                visibleToTeam: true,
                people: [],
                groups: [],
                assignedGroups: [],
              },
            ],
            nextCursor: null,
          },
        },
      },
    },
  };
}
