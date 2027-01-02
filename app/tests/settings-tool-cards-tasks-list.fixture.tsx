import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { Fragment } from "react";
import { createRoot } from "react-dom/client";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { TaskRow } from "@/components/tasks/task-row";
import { Separator } from "@/components/ui/separator";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import type { ListedTask } from "@/lib/tasks/groups";
import type { BotTask } from "@/lib/tasks/queries";
import { queryClient } from "@/query-client";
import { DEPLOYMENT_PATH, deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import {
  TASKS_CALLS,
  type TasksCall,
  tasksWaitingRequests,
  WRITER,
} from "./settings-tool-cards-tasks-list.calls";

/**
 * `manage_tasks_list`'s card in a real conversation, beside the task rows it changes (a Bot's
 * Activity rows, `TaskRow`), for settings-tool-cards-tasks-list-layout.test.tsx to load in a
 * browser. This page plays the server.
 *
 * Each conversation is the app's own transcript (`ChatTranscript`) given the messages a turn leaves:
 * calls waiting on the person, which the transcript draws as approval cards from the approvals this
 * page serves, and calls that ran or were refused. The rows are the real ones, holding the same tasks
 * the cards draw, so the two can be compared side by side.
 */
setCurrentOrganization("default");

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const path = url.pathname;
  if (!path.startsWith("/api/")) return original(input, init);
  const approvals = approvalInboxResponse(path, {
    requests: tasksWaitingRequests(),
  });
  if (approvals) return approvals;
  // Inbox's jobs are drawn where the new design is on; the Tasks list's where it is off.
  if (path === DEPLOYMENT_PATH)
    return Response.json({
      ...deploymentBody(),
      redesign: location.pathname.startsWith("/conversation/inbox-"),
    });
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryDefaults(agentListQueryOptions().queryKey, {
  staleTime: Infinity,
});
queryClient.setQueryData(agentListQueryOptions().queryKey, [WRITER] as never);

/** The messages one call leaves: the person's ask, the Bot's call, and its result when it has one. */
function turn(call: TasksCall): Message[] {
  const messages: Message[] = [
    { id: `${call.id}-ask`, role: "user", content: call.ask },
    {
      id: `${call.id}-call`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: call.id,
          type: "function",
          function: {
            name: `mcp__openbot-settings__${call.tool}`,
            arguments: JSON.stringify(call.args),
          },
        },
      ],
    },
  ];
  if (call.result !== undefined)
    messages.push({
      id: `${call.id}-result`,
      role: "tool",
      toolCallId: call.id,
      content: call.result,
    });
  return messages;
}

function Conversation() {
  const { scene } = useParams({ strict: false }) as { scene: string };
  const calls = TASKS_CALLS.filter((call) => call.scene === scene);
  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <ChatTranscript
        busy={false}
        messages={calls.flatMap(turn)}
        restoring={false}
      />
    </div>
  );
}

const at = "2026-12-11T09:00:00.000Z";
const botTask = (over: Partial<BotTask>): BotTask => ({
  id: "t",
  agentId: WRITER.id,
  channelId: "channel-t",
  threadId: "thread-t",
  title: "",
  why: null,
  origin: "check_in",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originChannelId: null,
  status: "working",
  failure: null,
  failedAt: null,
  stoppedAt: null,
  next: null,
  resolvedAt: null,
  createdAt: at,
  updatedAt: at,
  ...over,
});

/** The same tasks the cards draw, as a Bot's Activity lists them after each change. */
const ROWS: ListedTask[] = [
  {
    task: botTask({
      id: "t-report",
      channelId: "channel-t-report",
      title: "Draft the Q4 board report",
      status: "failed",
      stoppedAt: at,
    }),
    status: "failed",
  },
  {
    task: botTask({
      id: "t-venue",
      channelId: "channel-t-venue",
      title: "Book a venue for the offsite in March",
    }),
    status: "working",
  },
  {
    task: botTask({
      id: "t-invoices",
      channelId: "channel-t-invoices",
      title: "Chase the three overdue Northwind invoices",
      status: "ready_for_review",
    }),
    status: "ready_for_review",
  },
];

/** The task rows, as a Bot's Activity draws them, in the app's frame. */
function TaskRows() {
  return (
    <div className="mx-auto w-full max-w-2xl p-6">
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        {ROWS.map((listed, index) => (
          <Fragment key={listed.task.id}>
            {index > 0 ? <Separator /> : null}
            <TaskRow listed={listed} />
          </Fragment>
        ))}
      </div>
    </div>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app-frame",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-y-auto">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    appRoute.addChildren([
      createRoute({
        getParentRoute: () => appRoute,
        path: "/conversation/$scene",
        component: Conversation,
      }),
      createRoute({
        getParentRoute: () => appRoute,
        path: "/task-rows",
        component: TaskRows,
      }),
    ]),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => null,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
