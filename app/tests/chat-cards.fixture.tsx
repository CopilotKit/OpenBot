import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import type { ConnectPrompt } from "@openbot/shared/connect-prompt";
import { DEFAULT_USER_PREFERENCES } from "@openbot/shared/user-preferences";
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
import { AppAccessCard } from "@/components/channels/app-access-card";
import { TranscriptAttachments } from "@/components/channels/chat-transcript";
import { GALLERY as CARDS } from "@/components/gallery/cards";
import { GALLERY as CHARTS } from "@/components/gallery/charts";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import { TaskCard } from "@/components/tasks/task-thread";
import { TooltipProvider } from "@/components/ui/tooltip";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { queryClient } from "@/query-client";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import { appAccess } from "./app-access-fixture";
import { botAppPath, botAppResponse } from "./bot-grants-api";
import { botPath, botResponse } from "./bots-api";

/**
 * The cards a conversation draws, on a page of their own for chat-cards.test.tsx to bundle and load
 * in a browser, in the transcript's column: three a Bot draws (progress, figures, a record), the
 * starter tasks above the box, a task the Bot started in each of four states, an app to connect
 * and one that is ready, and the files a person sent. The server is this page: every read is answered at
 * the API's address and in its shape. `?theme=dark` draws it dark.
 */
setCurrentOrganization("default");
const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");

const USER = "u-1";
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  transcription: false,
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: USER,
  name: "Dana Reyes",
  email: "dana@example.com",
});
// No tour claimed yet: the starter tasks show.
queryClient.setQueryData(
  userPreferencesQueryOptions(USER).queryKey,
  DEFAULT_USER_PREFERENCES,
);

const ago = (seconds: number) =>
  new Date(Date.now() - seconds * 1000).toISOString();

/** A task as the API answers it (getTask), in the state each card is about. */
function task(id: string, overrides: Record<string, unknown>) {
  return {
    id,
    botId: "general-assistant",
    conversationId: `channel_${id}`,
    threadId: `thread_${id}`,
    title: "Find the two emails needing attention",
    why: null,
    origin: "delegated",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    originConversationId: "channel_main",
    agent: null,
    status: "working",
    failure: null,
    failedAt: null,
    stoppedAt: null,
    workingSince: null,
    tryingAgainAt: null,
    lastActivityAt: ago(30),
    next: null,
    resolvedAt: null,
    createdAt: ago(600),
    updatedAt: ago(30),
    ...overrides,
  };
}
const TASKS: Record<string, ReturnType<typeof task>> = {
  needs: task("needs", { status: "needs_input", lastActivityAt: ago(30) }),
  working: task("working", {
    status: "working",
    workingSince: ago(17),
    lastActivityAt: ago(5),
  }),
  done: task("done", {
    title: "Show the component gallery",
    status: "ready_for_review",
    lastActivityAt: ago(60),
  }),
  // One OpenBot stopped before its Bot finished: paused, its badge says why.
  stopped: task("stopped", {
    title: "Sort this week's receipts",
    status: "stopped",
    stopReason: "step_limit",
    lastActivityAt: ago(120),
  }),
};

const GMAIL = "composio-gmail";
const CALENDAR = "composio-googlecalendar";
const APPS = {
  [GMAIL]: appAccess({ state: "not_connected" }),
  [CALENDAR]: appAccess({ key: CALENDAR, displayName: "Google Calendar" }),
};

window.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input), location.href);
  const path = url.pathname;
  const asked = path.match(/\/tasks\/([^/]+)$/)?.[1];
  if (asked && TASKS[asked]) return Response.json({ task: TASKS[asked] });
  if (path === APPS_SETTING_PATH) return appsSettingResponse(true);
  if (path === botPath("expenses"))
    return botResponse({ id: "expenses", name: "Expenses", mine: false });
  for (const [key, access] of Object.entries(APPS))
    if (path === botAppPath("expenses", key)) return botAppResponse(access);
  if (path.includes("/api/plugins/connections"))
    return Response.json({ connections: [], redirectUri: null });
  // A person's file is still there when asked.
  if (path.startsWith("/api/attachments/"))
    return new Response(null, {
      status: 200,
      headers: { "content-length": "131072" },
    });
  return Response.json({});
}) as typeof fetch;

const prompt = (serverId: string, title: string): ConnectPrompt => ({
  serverId,
  title,
  message: `You have not connected your ${title} account. Connect it and ask again.`,
  agentId: "expenses",
});

function Cards() {
  return (
    <div className="min-h-svh bg-background text-foreground">
      <div
        className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-8"
        data-transcript-column=""
      >
        {[...CHARTS, ...CARDS]
          .filter(({ name }) =>
            ["showProgress", "showMetrics", "showRecord"].includes(name),
          )
          .map(({ name, Component, preview }) => (
            <section data-part={name} key={name}>
              <Component {...preview} />
            </section>
          ))}
        <section data-part="suggestions">
          <StarterSuggestions
            bot={{ packageBotId: "personal-assistant" }}
            onSelect={() => {}}
          />
        </section>
        {Object.keys(TASKS).map((id) => (
          <section data-part={`task-${id}`} key={id}>
            <TaskCard
              brief="Use Gmail to read the user's emails from the past 24 hours and identify the top two needing attention, explaining why."
              channelId={`channel_${id}`}
              taskId={id}
              title={TASKS[id]?.title ?? ""}
            />
          </section>
        ))}
        <section data-part="app-to-connect">
          <AppAccessCard prompt={prompt(GMAIL, "Gmail")} />
        </section>
        <section data-part="app-ready">
          <AppAccessCard prompt={prompt(CALENDAR, "Google Calendar")} />
        </section>
        <section className="flex flex-col" data-part="files">
          <TranscriptAttachments
            attachments={[
              {
                id: "a-1",
                attachmentId: "doc-1",
                url: "/api/attachments/doc-1",
                filename: "Q3 board update.pdf",
                modality: "document",
                mimeType: "application/pdf",
                sizeBytes: 131_072,
              },
              {
                id: "a-2",
                attachmentId: "doc-2",
                url: "/api/attachments/doc-2",
                filename: "Pipeline.xlsx",
                modality: "document",
                mimeType:
                  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                sizeBytes: 14_336,
              },
            ]}
          />
        </section>
      </div>
    </div>
  );
}

const rootRoute = createRootRoute({ component: Outlet });
const router = createRouter({
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: Cards,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      component: () => <p>the thread</p>,
    }),
  ]),
  history: createBrowserHistory(),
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
