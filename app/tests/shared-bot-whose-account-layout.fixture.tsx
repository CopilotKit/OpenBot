import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { AppsSections } from "@/components/bot-profile/access";
import { SharingSections } from "@/components/bot-profile/sharing";
import { PageShell } from "@/components/layout/page-shell";
import { TeamBotConsents } from "@/components/settings/team-bot-consents";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentProfile } from "@/lib/agents/queries";
import type { AppAccess } from "@/lib/app-access/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  APPS_SETTING_PATH,
  appsSettingResponse,
  DEPLOYMENT_PATH,
} from "./admin-settings-api";
import { appAccess } from "./app-access-fixture";
import {
  APP_SETUP_PATH,
  appSetupResponse,
  botAppsPath,
  botAppsResponse,
  botGrantsPath,
  botGrantsResponse,
  GIVEABLE_APPS_PATH,
  giveableAppsResponse,
} from "./bot-grants-api";
import { answerTeamBots, botPath, botResponse } from "./bots-api";

/**
 * A team OpenBot's shared Finance Bot, for shared-bot-whose-account-layout.test.tsx to bundle and
 * load in a browser. Everybody it reaches uses their own Gmail and Google Drive, asked first; Slack
 * is the organization's shared account. This page plays the server.
 *
 * - `/sharing`: the owner's Sharing page, unpublished.
 * - `/theirs`: a colleague's view of the same Bot's Apps page, Gmail on their own account and asking
 *   first, with Allow.
 * - `/settings`: Settings, Approvals, Shared Bots.
 *
 * `?theme=dark` draws it dark.
 */
setCurrentOrganization("default");

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");
const theirs = location.pathname === "/theirs";

const BOT = "finance";

const OWNER_APPS: AppAccess[] = [
  appAccess({ teammatesUse: "own", accountHolder: "you" }),
  appAccess({
    key: "composio-googledrive",
    displayName: "Google Drive",
    teammatesUse: "own",
    accountHolder: "you",
  }),
  appAccess({
    key: "composio-slack",
    displayName: "Slack",
    account: "shared",
    accountHolder: null,
    teammatesUse: null,
  }),
];
let colleagueGmail: AppAccess = appAccess({
  accountHolder: "you",
  asksFirst: true,
  teammatesUse: "own",
});

const AGENT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id: BOT,
  name: "Finance",
  title: "Finance",
  roleDescription: "Expenses and invoices.",
  avatarSeed: "f",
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
  canManage: !theirs,
  mine: !theirs,
};

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), location.origin);
  const path = url.pathname;
  const method = (init?.method ?? "GET").toUpperCase();
  if (!path.startsWith("/api/")) return original(input, init);
  if (path === DEPLOYMENT_PATH)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
    });
  if (path === ME_PATH)
    return meResponse({ user: { id: "usr_me", role: "member", name: "Me" } });
  if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
  if (path === botPath(BOT)) return botResponse(AGENT);
  if (path === APP_SETUP_PATH) return appSetupResponse();
  if (method === "GET" && path.startsWith(botAppsPath(BOT)))
    return botAppsResponse(theirs ? [colleagueGmail] : OWNER_APPS);
  if (path.startsWith(botGrantsPath(BOT))) return botGrantsResponse({});
  if (path.startsWith(GIVEABLE_APPS_PATH))
    return giveableAppsResponse([
      {
        key: "composio-gmail",
        displayName: "Gmail",
        logo: null,
        account: "personal",
      },
      {
        key: "composio-googledrive",
        displayName: "Google Drive",
        logo: null,
        account: "personal",
      },
    ]);
  if (method === "POST" && path.endsWith("/answer-consent")) {
    colleagueGmail = { ...colleagueGmail, asksFirst: false };
    return new Response(null, { status: 204 });
  }
  const teamBots = answerTeamBots(input, init, []);
  if (teamBots) return teamBots;
  if (path.includes("/shared-use/bot/")) return Response.json({ apps: [] });
  if (path.includes("/shared-use")) return Response.json({ requests: [] });
  if (path.endsWith("/handoff"))
    return Response.json({
      handoff: {
        enabled: false,
        canGrant: false,
        reachable: [],
        grantable: false,
      },
    });
  return Response.json({ error: "Not found." }, { status: 404 });
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });

const shell = (title: string, body: React.ReactNode) => () => (
  <div className="min-h-svh bg-background text-foreground">
    <PageShell title={title}>{body}</PageShell>
  </div>
);

const root = createRootRoute({ component: Outlet });
const router = createRouter({
  routeTree: root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: "/sharing",
      component: shell("Sharing", <SharingSections agent={AGENT} />),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/theirs",
      component: shell("Apps", <AppsSections agent={AGENT} />),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/settings",
      component: shell("Approvals", <TeamBotConsents />),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/connections",
      component: () => null,
    }),
  ]),
  history: createBrowserHistory(),
});

const mount = document.getElementById("root");
if (mount) {
  createRoot(mount).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
