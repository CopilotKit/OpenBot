import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { createRoot } from "react-dom/client";
import { PageShell } from "@/components/layout/page-shell";
import { UpdateKindChannels } from "@/components/settings/update-routing";
import { SettingsFrame } from "@/components/settings-frame/settings-frame";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { apiKeyListQueryOptions } from "@/lib/api-keys/queries";
import { approvalSettingsOptions } from "@/lib/approvals";
import { authKeys } from "@/lib/auth/queries";
import { updateRoutingQueryOptions } from "@/lib/bot-lifecycle/queries";
import { transportsQueryOptions } from "@/lib/delivery";
import { deploymentKeys } from "@/lib/deployment/queries";
import { memoriesQueryOptions } from "@/lib/memory";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { savedLoginsQueryOptions } from "@/lib/passwords/queries";
import { sessionListQueryOptions } from "@/lib/sessions/queries";
import { skillListQueryOptions } from "@/lib/skills/queries";
import { morningBriefSettingsQueryOptions } from "@/lib/tasks-list/queries";
import { queryClient } from "@/query-client";
import { Route as AccountAccess } from "@/routes/_authed/settings/account-access";
import { Route as Approvals } from "@/routes/_authed/settings/approvals";
import { Route as EveryBot } from "@/routes/_authed/settings/every-bot";
import { Route as Notifications } from "@/routes/_authed/settings/notifications";
import { Route as SettingsRoute } from "@/routes/_authed/settings/route";
import { real, routeTreeWith, under } from "./real-route-ids";

/**
 * The personal group's Settings pages in the new design, for personal-settings-layout.test.tsx to
 * load in a browser: Every Bot, Account access, Notifications with one kind's channels, and
 * Approvals, each the app's own route component inside Settings' frame. What they read is put in the
 * app's own cache in the server's shapes; anything else the server answers with nothing.
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: true,
  edition: "team",
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: "u1",
  name: "Avery Chen",
  email: "avery@northstar.example",
  role: "member",
});
queryClient.setQueryData(organizationKeys.mine(), {
  currentId: "default",
  organizations: [{ id: "default", name: "Northstar" }],
});

const bots = [
  { id: "b1", name: "Research", avatarSeed: "research" },
  { id: "b2", name: "Inbox helper", avatarSeed: "inbox" },
];
queryClient.setQueryData(agentListQueryOptions().queryKey, bots as never);
queryClient.setQueryData(memoriesQueryOptions().queryKey, [
  { id: "m1", content: "Prefers short answers.", formedByBotId: null },
  { id: "m2", content: "Works from Lisbon.", formedByBotId: null },
  { id: "m3", content: "Tracks the Q1 launch.", formedByBotId: "b1" },
] as never);
queryClient.setQueryData(skillListQueryOptions().queryKey, [
  {
    id: "s1",
    slug: "s1",
    title: "Weekly report",
    ownerUserId: null,
    grantedTo: [],
  },
  {
    id: "s2",
    slug: "s2",
    title: "Triage",
    ownerUserId: "u1",
    grantedTo: ["b2"],
  },
] as never);
queryClient.setQueryData(approvalSettingsOptions().queryKey, {
  enabled: false,
  rules: [],
  teamRules: [],
  preferences: {
    enabled: false,
    autoReview: false,
    hostCommands: "ask",
    mode: null,
    effectiveMode: "manual",
  },
  team: {
    defaultMode: "manual",
    autoModeAvailable: true,
    skipApprovalsAvailable: true,
    customRulesEnabled: true,
    enforceAutoReview: false,
  },
  hostCommands: "ask",
} as never);
queryClient.setQueryData(savedLoginsQueryOptions().queryKey, {
  passwordManager: false,
  logins: [{ id: "l1" }, { id: "l2" }],
} as never);
queryClient.setQueryData(sessionListQueryOptions().queryKey, {
  state: "ready",
  sessions: [{ id: "x1" }, { id: "x2" }, { id: "x3" }],
} as never);
queryClient.setQueryData(apiKeyListQueryOptions().queryKey, {
  state: "ready",
  apiKeys: [{ id: "k1" }],
} as never);
// Raw as the server sends them: the factories pick out their part (`select`).
queryClient.setQueryData(updateRoutingQueryOptions().queryKey, {
  routing: {
    progress: ["push"],
    decision: "all",
    question: [],
    attention: ["push", "slack"],
  },
} as never);
queryClient.setQueryData(transportsQueryOptions().queryKey, {
  push: true,
  slack: true,
  teams: false,
  sms: true,
} as never);
queryClient.setQueryData(morningBriefSettingsQueryOptions().queryKey, {
  enabled: true,
  time: "08:00",
  weekdays: [1, 2, 3, 4, 5],
  timeZone: "Europe/Lisbon",
  nextAt: null,
} as never);

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  if (!url.pathname.startsWith("/api/")) return original(input, init);
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

function Progress() {
  return (
    <PageShell
      description="Replies and results from work you weren't watching."
      title="Progress"
    >
      <UpdateKindChannels kind="progress" />
    </PageShell>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });
// The other sections' addresses the frame links to, as blank pages inside the same frame.
const frame = createRoute({
  getParentRoute: () => rootRoute,
  id: "frame",
  component: SettingsFrame,
});
const page = (path: string, view: () => React.ReactNode = () => null) =>
  createRoute({ getParentRoute: () => frame, path, component: view });
// A Settings page of the test's own, inside Settings' real frame.
const setting = (path: string, view: () => React.ReactNode = () => null) =>
  under(SettingsRoute, { path, component: view });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: routeTreeWith(rootRoute, [
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => null,
    }),
    real(SettingsRoute, { take: [], component: SettingsFrame }),
    real(EveryBot),
    real(AccountAccess),
    real(Notifications),
    setting("/notifications/progress", Progress),
    real(Approvals),
    setting("/"),
    setting("/providers"),
    setting("/computer"),
    setting("/activity"),
    setting("/vault"),
    setting("/sessions"),
    setting("/api-keys"),
    setting("/organization"),
    setting("/usage"),
    setting("/import"),
    frame.addChildren([
      page("/routines"),
      page("/memory"),
      page("/skills"),
      page("/connections"),
      page("/chief-of-staff/settings"),
      page("/bots"),
      page("/artifacts"),
      page("/admin"),
    ]),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
