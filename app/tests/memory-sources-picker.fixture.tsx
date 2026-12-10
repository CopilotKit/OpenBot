import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { PageShell } from "@/components/layout/page-shell";
import { MemorySources } from "@/components/memory/sources";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A Bot's Memory page, its App sources section as the page draws it, for
 * memory-sources-picker-browser.test.tsx to bundle and load in a browser. What the Bot can read is
 * the server's own answer, a page at a time:
 *
 * - `?tools=long`: 300 sources across 15 apps, the list Nathan opened (2026-12-09);
 * - `?tools=real`: the handful a Bot with GitHub, Gmail, Calendar, Linear, Notion and Slack has;
 * - `?tools=none`: a Bot with no app it can read from.
 */
const params = new URLSearchParams(location.search);
const kind = params.get("tools") ?? "real";

type Tool = {
  ref: string;
  title: string;
  app: string;
  label: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

const tool = (
  app: string,
  slug: string,
  label: string,
  description: string,
  properties: Record<string, unknown> = {},
): Tool => ({
  ref: `composio-${app.toLowerCase().replaceAll(" ", "")}/${slug}`,
  title: `${app}: ${label}`,
  app,
  label,
  description,
  inputSchema: { type: "object", properties },
});

const REAL: Tool[] = [
  tool(
    "GitHub",
    "GITHUB_LIST_ISSUES_ASSIGNED_TO_THE_AUTHENTICATED_USER",
    "Issues assigned to you",
    "Open issues assigned to you, across your repositories.",
  ),
  tool(
    "GitHub",
    "GITHUB_LIST_PULL_REQUESTS",
    "Pull requests in a repository",
    "The open pull requests in one repository.",
    { repo: { type: "string", title: "Repository" } },
  ),
  tool(
    "Gmail",
    "GMAIL_FETCH_EMAILS",
    "Recent emails",
    "Emails you received in the last two weeks.",
  ),
  tool(
    "Google Calendar",
    "GOOGLECALENDAR_EVENTS_LIST",
    "Upcoming events",
    "Your meetings and events for the next month.",
  ),
  tool(
    "Linear",
    "LINEAR_LIST_ISSUES",
    "Issues assigned to you",
    "Linear issues assigned to you that aren't done.",
  ),
  tool(
    "Notion",
    "NOTION_SEARCH_PAGES",
    "Pages shared with you",
    "The Notion pages you can open, newest first.",
  ),
  tool(
    "Slack",
    "SLACK_FETCH_CONVERSATION_HISTORY",
    "A channel's messages",
    "The messages posted in one Slack channel.",
    { channel: { type: "string", title: "Channel" } },
  ),
];

const APPS = [
  "Asana",
  "Confluence",
  "Dropbox",
  "GitHub",
  "Gmail",
  "Google Calendar",
  "Google Drive",
  "HubSpot",
  "Jira",
  "Linear",
  "Notion",
  "Outlook",
  "Salesforce",
  "Slack",
  "Zendesk",
];
const LONG: Tool[] = APPS.flatMap((app) =>
  Array.from({ length: 20 }, (_, at) =>
    tool(
      app,
      `LIST_RECORDS_${at + 1}`,
      `Records list ${String(at + 1).padStart(2, "0")}`,
      `Records of kind ${at + 1} from your ${app} account.`,
    ),
  ),
);

const TOOLS = kind === "long" ? LONG : kind === "none" ? [] : REAL;
const at = "2026-12-08T10:00:00.000Z";

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    String(input instanceof Request ? input.url : input),
    location.origin,
  );
  const path = url.pathname;
  const method = (init?.method ?? "GET").toUpperCase();
  if (path.endsWith("/memory-source-tools")) {
    // A page at a time, as the server answers: `limit` after the cursor.
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const start = Number(url.searchParams.get("cursor")?.slice(1) ?? 0);
    const end = Math.min(start + limit, TOOLS.length);
    return Response.json({
      tools: TOOLS.slice(start, end),
      nextCursor: end < TOOLS.length ? `p${end}` : null,
    });
  }
  if (path.endsWith("/people/me/memory-sources") && method === "GET")
    return Response.json({
      sources: [
        {
          id: "s1",
          botId: "expenses",
          toolRef: "composio-gmail/GMAIL_FETCH_EMAILS",
          title: "Receipts in Gmail",
          args: {},
          enabled: true,
          syncStatus: "succeeded",
          syncError: null,
          lastSyncAt: at,
          nextSyncAt: at,
          createdAt: at,
          updatedAt: at,
        },
      ],
      nextCursor: null,
    });
  if (path.endsWith("/bots"))
    return Response.json({ bots: [], nextCursor: null });
  return Response.json({});
}) as typeof fetch;

setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.capabilities(), {
  dataChanged: [],
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
});

/** The Bot's Memory page as `bots.$agentId.memory.tsx` draws it, the Bot already read. */
function MemoryPage() {
  return (
    <div className="flex h-svh flex-col overflow-hidden bg-background text-foreground">
      <PageShell
        backButton={{
          label: "Expenses",
          linkProps: { params: { agentId: "expenses" }, to: "/bots/$agentId" },
        }}
        description="Choose which apps this Bot keeps records from."
        title="Memory"
      >
        <MemorySources agentId="expenses" />
      </PageShell>
    </div>
  );
}

const rootRoute = createRootRoute({ component: Outlet });
const router = createRouter({
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/$agentId/memory",
      component: MemoryPage,
    }),
  ]),
  history: createMemoryHistory({ initialEntries: ["/bots/expenses/memory"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
