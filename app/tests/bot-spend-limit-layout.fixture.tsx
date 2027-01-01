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
import { BotSpendLimitPage } from "@/components/org-pages/bot-spend-limit-page";
import { MonthlySpendPage } from "@/components/org-pages/monthly-spend-page";
import { SettingsFrame } from "@/components/settings-frame/settings-frame";
import { SettingsToolCall } from "@/components/settings-tools/settings-tool-card";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentListQueryOptions, agentQueryOptions } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";
import { CALLS } from "./settings-tool-cards-bot-spend.calls";

/**
 * A Bot's spend limit in the new design, for bot-spend-limit-layout.test.tsx to load in a browser:
 * Monthly spend, a Bot's own limit page (under its limit, at it, with no limit, and as somebody who
 * can't change it), and `manage_bot_spend_limit`'s cards in the chat column, each the app's own
 * component inside Settings' frame, with the server's answers in the spec's shapes.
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

const bots = [
  { id: "b1", name: "Research", avatarSeed: "research", finish: "cobalt" },
  { id: "b2", name: "Inbox helper", avatarSeed: "inbox", finish: "ruby" },
  { id: "b3", name: "Release notes writer", avatarSeed: "notes" },
  {
    id: "b4",
    name: "Quarterly planning assistant for the operations team",
    avatarSeed: "plan",
  },
];
queryClient.setQueryData(
  agentListQueryOptions(false, "organization").queryKey,
  bots as never,
);
for (const bot of bots)
  queryClient.setQueryData(agentQueryOptions(bot.id).queryKey, bot as never);

function spend(botId: string) {
  const spent = { b1: 12.4, b2: 50.2, b3: 3, b4: 44.2 }[botId] ?? 0;
  return {
    botId,
    monthlyLimitUsd: botId === "b3" ? null : 50,
    spentUsd: spent,
    unpricedRequests: 0,
    periodStart: "2026-12-01T00:00:00Z",
    resetsAt: "2027-01-01T00:00:00Z",
    warnAt: 0.85,
    state:
      botId === "b2"
        ? "reached"
        : botId === "b3"
          ? "none"
          : botId === "b4"
            ? "near"
            : "under",
    // Somebody who isn't an admin reads the near one.
    canChange: botId !== "b4",
    changed: null,
  };
}

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const path = url.pathname;
  if (!path.startsWith("/api/")) return original(input, init);
  const limit = path.match(/\/bots\/([^/]+)\/spend-limit$/);
  if (limit?.[1]) return Response.json(spend(limit[1]));
  return Response.json({ detail: "not served" }, { status: 404 });
}) as typeof fetch;

/** `manage_bot_spend_limit`'s cards, at the chat column's width. */
function Cards() {
  return (
    <section
      aria-label="Conversation"
      className="mx-auto flex w-full max-w-[720px] flex-col gap-4 p-4"
    >
      {CALLS.map((call) => (
        <div data-part={call.id} key={call.id}>
          <SettingsToolCall
            args={JSON.stringify(call.args)}
            name={`mcp__openbot-settings__${call.tool}`}
            result={call.result}
          />
        </div>
      ))}
    </section>
  );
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
      component: Cards,
    }),
    frame.addChildren([
      page("/admin/spend", MonthlySpendPage),
      ...bots.map((bot) =>
        page(`/admin/spend/${bot.id}`, () => (
          <BotSpendLimitPage botId={bot.id} />
        )),
      ),
      page("/admin"),
      page("/settings"),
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
