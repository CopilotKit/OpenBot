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
import { BillEstimatePage } from "@/components/org-pages/bill-estimate-page";
import { BillingPage } from "@/components/org-pages/billing-page";
import { MonthlySpendPage } from "@/components/org-pages/monthly-spend-page";
import { RunUsagePage } from "@/components/org-pages/run-usage-page";
import { InvitePage } from "@/components/organizations/invite-page";
import { MemberPage } from "@/components/organizations/member-page";
import { OrganizationSettingsPage } from "@/components/organizations/organization-settings-page";
import { SettingsFrame } from "@/components/settings-frame/settings-frame";
import { TeamsPage } from "@/components/teams/teams-page";
import { TooltipProvider } from "@/components/ui/tooltip";
import { UsagePage } from "@/components/usage/usage-report";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";
import { THREE_SEATS, THREE_SEATS_NO_LIST } from "./seat-price-list";

/**
 * The organization group's pages in the new design, for org-settings-layout.test.tsx to load in a
 * browser: Organization, a member's page, Invite a member, Teams, Billing, Usage (runs) with its
 * tokens, and Monthly spend,
 * each the app's own component inside Settings' frame. The server's answers are in the spec's
 * shapes, for an owner of Northstar on the free trial.
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(deploymentKeys.botAdmin("default"), true);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: true,
  edition: "team",
  tokenUsage: true,
  hostedSignIn: true,
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: "u1",
  name: "Avery Chen",
  email: "avery@northstar.example",
  role: "owner",
});
queryClient.setQueryData(organizationKeys.mine(), {
  currentId: "default",
  organizations: [{ id: "default", name: "Northstar", role: "owner" }],
});

const members = [
  {
    id: "u1",
    name: "Avery Chen",
    email: "avery@northstar.example",
    image: null,
    role: "owner",
  },
  {
    id: "u2",
    name: "Priya Raman",
    email: "priya@northstar.example",
    image: null,
    role: "admin",
  },
  {
    id: "u3",
    name: "Sam Okafor",
    email: "sam.okafor.with.a.long.address@northstar.example",
    image: null,
    role: "member",
  },
];
const bots = [
  { id: "b1", name: "Research", avatarSeed: "research", finish: "cobalt" },
  { id: "b2", name: "Inbox helper", avatarSeed: "inbox", finish: "ruby" },
  { id: "b3", name: "Release notes writer", avatarSeed: "notes" },
];
// Usage names a person's Bots from their list; Monthly spend reads the organization's.
queryClient.setQueryData(agentListQueryOptions().queryKey, bots as never);
queryClient.setQueryData(
  agentListQueryOptions(false, "organization").queryKey,
  bots as never,
);

/** `?no-runs-count` on the page's address: a server that sends the free runs' share but no count. */
const asked = new URLSearchParams(location.search);
const counted = !asked.has("no-runs-count");
/** `?no-rates`: a server that predates the price list, which sends the plan's three numbers alone. */
const listed = !asked.has("no-rates");

const plan = {
  required: true,
  status: "free",
  freeRunsUsedPercent: 42,
  ...(counted ? { freeRunsUsed: 212, freeRunsLimit: 500 } : {}),
  trialEndsAt: null,
  renewsAt: null,
  addCardUrl: null,
  // `?no-payment-page`: billing isn't switched on for the organization yet, though it is priced.
  billingUrl: asked.has("no-payment-page")
    ? null
    : "https://pay.example/session",
  cardOnFile: false,
  // `?address-needed`: the billing address is missing, so sales tax can't be worked out.
  ...(asked.has("address-needed") ? { billingAddressNeeded: true } : {}),
};

function counts(totalTokens: number) {
  return {
    requests: totalTokens ? 3 : 0,
    unreportedRequests: 0,
    inputTokens: Math.round(totalTokens * 0.7),
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: totalTokens - Math.round(totalTokens * 0.7),
    reasoningTokens: 0,
    totalTokens,
  };
}

/** Thirty days of tokens ending today, by Bot. */
function report(url: URL) {
  const to = url.searchParams.get("to") ?? "2026-12-31";
  const from = url.searchParams.get("from") ?? to;
  const days: string[] = [];
  for (
    let at = Date.parse(`${from}T00:00:00Z`);
    at <= Date.parse(`${to}T00:00:00Z`);
    at += 86_400_000
  )
    days.push(new Date(at).toISOString().slice(0, 10));
  const weights = [6, 12, 4, 14, 9, 13, 8, 9, 5, 14, 18, 7, 8, 12, 15];
  const periods = days.map((start, index) => ({
    start,
    totals: counts((weights[index % weights.length] ?? 1) * 1400),
    groups: [],
    otherTokens: 0,
  }));
  const total = periods.reduce((all, one) => all + one.totals.totalTokens, 0);
  const groups = [
    { key: "b1", name: "Research", share: 0.55 },
    { key: "b2", name: "Inbox helper", share: 0.3 },
    { key: "b3", name: "Release notes writer", share: 0.15 },
  ].map((group) => ({
    key: group.key,
    name: group.name,
    people: 1,
    totals: counts(Math.round(total * group.share)),
  }));
  return {
    from,
    to,
    people: 1,
    totals: counts(total),
    periods,
    groups,
    nextCursor: null,
  };
}

/** The runs of the last 7 or 30 days, the organization's or the person's own, by Bot. */
function runs(url: URL) {
  const days = url.searchParams.get("days") === "30" ? 30 : 7;
  const mine = url.searchParams.get("person") === "me";
  const weights = [6, 12, 4, 14, 9, 13, 8, 9, 5, 14, 18, 7, 8, 12, 15];
  const perDay = Array.from({ length: days }, (_, index) => ({
    date: new Date(Date.UTC(2026, 11, 31 - days + 1 + index))
      .toISOString()
      .slice(0, 10),
    runs: (weights[index % weights.length] ?? 1) * (mine ? 1 : 4),
  }));
  const total = perDay.reduce((all, day) => all + day.runs, 0);
  const research = Math.round(total * 0.55);
  const inbox = Math.round(total * 0.3);
  return {
    days,
    from: perDay[0]?.date,
    to: "2026-12-31",
    total,
    perDay,
    byBot: [
      { botId: "b1", name: "Research", runs: research },
      { botId: "b2", name: "Inbox helper", runs: inbox },
      { botId: "b3", name: null, runs: total - research - inbox },
    ],
  };
}

function spend(botId: string) {
  const spent = { b1: 12.4, b2: 50.2, b3: 3 }[botId] ?? 0;
  return {
    botId,
    monthlyLimitUsd: botId === "b3" ? null : 50,
    spentUsd: spent,
    unpricedRequests: 0,
    periodStart: "2026-12-01T00:00:00Z",
    resetsAt: "2027-01-01T00:00:00Z",
    warnAt: 0.85,
    state: botId === "b2" ? "reached" : botId === "b3" ? "none" : "under",
    canChange: true,
    changed: null,
  };
}

const ORGANIZATION = "/api/v2/organizations/default";
const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const path = url.pathname;
  if (!path.startsWith("/api/")) return original(input, init);
  if (path.endsWith("/plan/price"))
    return Response.json(listed ? THREE_SEATS : THREE_SEATS_NO_LIST);
  if (path.endsWith("/plan")) return Response.json(plan);
  if (path.endsWith("/token-usage")) return Response.json(report(url));
  if (path.endsWith("/run-usage")) return Response.json(runs(url));
  const limit = path.match(/\/bots\/([^/]+)\/spend-limit$/);
  if (limit?.[1]) return Response.json(spend(limit[1]));
  if (path === `${ORGANIZATION}/members`)
    return Response.json({
      members: members.map((one) => ({
        ...one,
        joinedAt: "2026-11-01T09:00:00.000Z",
        removable: one.id !== "u1",
        assignableRoles: one.id === "u1" ? [] : ["owner", "admin", "member"],
      })),
      nextCursor: null,
    });
  if (path === `${ORGANIZATION}/invitations`)
    return Response.json({ invitations: [], nextCursor: null });
  if (path === `${ORGANIZATION}/teams`)
    return Response.json({ teams: [], canCreate: true, nextCursor: null });
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  return Response.json({ detail: "not served" }, { status: 404 });
}) as typeof fetch;

function Usage() {
  return <UsagePage onSearch={() => {}} scope="mine" search={{}} />;
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const frame = createRoute({
  getParentRoute: () => rootRoute,
  id: "frame",
  component: SettingsFrame,
});
const page = (path: string, view: () => React.ReactNode = () => null) =>
  createRoute({ getParentRoute: () => frame, path, component: view });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => null,
    }),
    frame.addChildren([
      page("/settings/organization", OrganizationSettingsPage),
      page("/settings/organization/invite", InvitePage),
      page("/settings/organization/members/u3", () => (
        <MemberPage personId="u3" />
      )),
      page("/settings/teams", () => <TeamsPage />),
      page("/settings/billing", BillingPage),
      page("/settings/billing/estimate", BillEstimatePage),
      page("/settings/usage", () => <RunUsagePage />),
      page("/settings/usage/tokens", Usage),
      page("/admin/spend", MonthlySpendPage),
      page("/settings"),
      page("/settings/notifications"),
      page("/settings/every-bot"),
      page("/settings/connectors"),
      page("/settings/organization/invoices"),
      page("/settings/organization/cancel-plan"),
      page("/invitations"),
      page("/connections"),
      page("/admin"),
      page("/bot-admin/$botId"),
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
