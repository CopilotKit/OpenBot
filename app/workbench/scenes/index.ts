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
  learnedScene(),
];

/**
 * Bot admin's learned/ folder on a Bot the person may change: a skill the Bot learned for everyone
 * (global/), with its SKILL.md and a code file, and one it learned only for this person (per-user/).
 */
function learnedScene(): AppScene {
  const botId = "deal-desk";
  const route = `/bots/${botId}/skills`;
  const scoring = {
    name: "Score deal risk",
    description: "Use before a pipeline review to rank open deals by risk.",
    scope: "global",
    source: {
      revision: "17",
      approvedAt: "2026-12-09T10:00:00Z",
      approvedBy: { id: "maya", name: "Maya Chen" },
      editedAt: "2026-12-12T15:30:00Z",
      editedBy: { id: "dev", name: "Dev Patel" },
    },
  };
  const preferences = {
    name: "Preferences",
    description: "How you like risk answers laid out.",
    scope: "personal",
    source: {
      revision: "4",
      approvedAt: null,
      approvedBy: null,
      editedAt: null,
      editedBy: null,
    },
  };
  const bot = {
    id: botId,
    name: "Deal Desk",
    title: "Deals",
    roleDescription: "Reviews the pipeline and flags risky deals.",
    avatarSeed: "deal-desk",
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
  };
  const skillAt = (scope: string) =>
    `GET /api/v2/organizations/:organizationId/bots/:botId/learned/${scope}/:skillName` as const;
  return {
    ...view("app-bot-learned", "A Bot's learned/ folder, in Bot admin", route),
    start: {
      route,
      host: "desktop",
      session: DEFAULT_SESSION,
      api: {
        "GET /api/v2/organizations/:organizationId/deployment": {
          mode: "value",
          body: {
            edition: "team",
            generativeUi: true,
            selfHostBanner: false,
            localEvaluation: false,
            authProviders: ["google", "microsoft"],
            ssoConfigured: false,
            ssoRequired: false,
            hostedSignIn: false,
            botAdmin: true,
          },
        },
        "GET /api/v2/organizations/:organizationId/bots": {
          mode: "value",
          body: { bots: [bot], nextCursor: null },
        },
        "GET /api/v2/organizations/:organizationId/bots/:botId": {
          mode: "value",
          body: { bot },
        },
        "GET /api/v2/organizations/:organizationId/bots/:botId/learned": {
          mode: "value",
          body: {
            globalReadable: true,
            global: [
              {
                ...scoring,
                files: [
                  { path: "SKILL.md", binary: false },
                  { path: "score_deal_risk.ts", binary: false },
                ],
              },
            ],
            personal: [
              { ...preferences, files: [{ path: "SKILL.md", binary: false }] },
            ],
          },
        },
        [skillAt("global")]: {
          mode: "value",
          body: {
            ...scoring,
            files: [
              {
                path: "SKILL.md",
                text: "---\nname: Score deal risk\ndescription: Use before a pipeline review to rank open deals by risk.\n---\n\n# Score deal risk\n\n1. Pull every open deal over $50k from the CRM.\n2. Run `score_deal_risk.ts` on each one.\n3. Explain the top 3 drivers for any deal scoring above 60.\n4. Show the results as a table, riskiest first.\n",
              },
              {
                path: "score_deal_risk.ts",
                text: 'export function scoreDealRisk(deal: Deal): number {\n  let score = 0;\n  if (deal.daysInStage > 30) score += 25;\n  if (!deal.championEngaged) score += 20;\n  if (deal.discount > 0.2) score += 15;\n  if (deal.stage === "negotiation" && deal.legalOpen) score += 20;\n  return Math.min(score, 100);\n}\n',
              },
            ],
          },
        },
        [skillAt("personal")]: {
          mode: "value",
          body: {
            ...preferences,
            files: [
              {
                path: "SKILL.md",
                text: "---\nname: Preferences\ndescription: How you like risk answers laid out.\n---\n\nShow risk scores as a table, riskiest first. Keep each driver to one line.\n",
              },
            ],
          },
        },
      },
    },
  };
}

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
