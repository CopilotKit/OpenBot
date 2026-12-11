import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import { BotPage } from "@/components/bot-profile/bot-tabs";
import { ChiefOfStaffActivityScreen } from "@/components/chief-of-staff/activity-screen";
import { ChiefOfStaffScheduleScreen } from "@/components/chief-of-staff/schedule-screen";
import { ChiefOfStaffSettingsPage } from "@/components/chief-of-staff/settings-page";
import { ChiefOfStaffTasksTab } from "@/components/chief-of-staff/tasks-tab";
import { SettingsToolCall } from "@/components/settings-tools/settings-tool-card";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { pluginKeys } from "@/lib/plugins/queries";
import { queryClient } from "@/query-client";
import {
  BOTS,
  CHIEF_OF_STAFF_CALLS,
  cosApi,
  STATE,
} from "./settings-tool-cards-chief-of-staff.calls";

/**
 * Every screen that says when a look runs, for schedule-clock-layout.test.tsx to load in a browser
 * set to one time zone while the person keeps another (`?zone=` and `?view=`):
 *
 * - `settings`: the Chief of Staff's Settings, with its Morning brief row and its Schedule row's Next,
 *   the two that once said two clocks on one screen; its Schedule screen; and its status card in a
 *   conversation, as `manage_chief_of_staff` draws it.
 * - `bot`: a Bot's Proactivity tab, a Bot that reports to that Chief of Staff and looks on its schedule.
 * - `tasks`: the Chief of Staff's page on its Tasks tab, its status line ("Last looked 10:02 AM") over
 *   what needs the person, each raised a while ago, and what was done.
 * - `activity`: the Chief of Staff's Activity screen, its looks and what each held back.
 *
 * The person's kept zone is the morning brief's (getMorningBriefSettings), as the server answers it.
 */
const params = new URLSearchParams(location.search);
const view = params.get("view") ?? "settings";
const ZONE = params.get("zone") ?? "America/Los_Angeles";
const ORG = "/api/v2/organizations/default";
const BOT = "inbox";
const HOUR = 3_600_000;
const now = Date.now();
const at = (hours: number) => new Date(now + hours * HOUR).toISOString();

/** The next look, about three hours from now: a time of day that differs on every clock. Read by the test. */
const NEXT_LOOK = new Date(
  Math.ceil((now + 3 * HOUR) / 900_000) * 900_000,
).toISOString();
(window as unknown as { nextLook: string }).nextLook = NEXT_LOOK;

const chief = {
  ...STATE,
  chiefOfStaff: {
    ...STATE.chiefOfStaff,
    nextSweepAt: NEXT_LOOK,
    lastRun: {
      ...STATE.chiefOfStaff.lastRun,
      startedAt: at(-2),
      finishedAt: at(-1.98),
    },
  },
};

const bot = { id: BOT, name: "Inbox Bot", avatarSeed: "inbox" };

/** One row of the Tasks list, as api/openapi/tasks.yaml answers it. */
function task(
  id: string,
  title: string,
  state: TaskListEntry["state"],
  given: Partial<TaskListEntry>,
): TaskListEntry {
  return {
    kind: id.startsWith("task:") ? "task" : "item",
    sourceId: id,
    id,
    state,
    speed: "today",
    rank: 1,
    title,
    detail: null,
    ask: state === "needs_you" ? "Decision" : null,
    bots: [{ ...bot, role: "holder" }],
    taskId: null,
    conversationId: null,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: at(-1),
    updatedAt: at(-1),
    doneAt: null,
    ...given,
  } as TaskListEntry;
}

const answers: Record<string, unknown> = {
  [`${ORG}/people/me/morning-brief`]: {
    enabled: true,
    time: "08:00",
    timeZone: ZONE,
    weekdays: [1, 2, 3, 4, 5],
    nextAt: at(20),
    lastAt: null,
    lastBriefId: null,
  },
  [`${ORG}/people/me/chief-of-staff`]: chief,
  [`${ORG}/bots/${BOT}`]: {
    bot: {
      ...bot,
      title: "Inbox",
      roleDescription: "Keeps your inbox under control.",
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
      assignedToMe: false,
      runsOnOpenBotModel: true,
      keyFromOpenBot: true,
    },
  },
  [`${ORG}/bots`]: { bots: [...BOTS, bot], nextCursor: null },
  [`${ORG}/check-ins`]: {
    checkIns: [
      {
        id: "c1",
        botId: BOT,
        conversationId: "own-inbox",
        focus: "Anything a customer is waiting on",
        subject: "Your inbox",
        sourceLink: null,
        enabled: true,
        intervalMinutes: 240,
        followsChiefOfStaff: true,
        nextRunAt: NEXT_LOOK,
        lastRunAt: at(-2),
        lastStatus: "idle",
        lastError: null,
        createdAt: at(-200),
        updatedAt: at(-200),
        lastRun: {
          outcome: "raised",
          trigger: "schedule",
          skipReason: null,
          why: null,
          itemsRaised: 1,
          startedAt: at(-2),
          finishedAt: at(-1.98),
        },
      },
    ],
    allowed: true,
    nextCursor: null,
  },
  [`${ORG}/check-in-items`]: { checkInItems: [], nextCursor: null },
  [`${ORG}/bots/${BOT}/check-in-note`]: { checkInNote: null },
  [`${ORG}/bots/${BOT}/check-in-pause`]: { pause: null },
  [`${ORG}/people/me/preferences`]: { proactive: "on", skin: "openbot" },
  [`${ORG}/people/me/task-list`]: {
    entries: [
      task("item:1", "Reply to the Acme renewal before Friday", "needs_you", {
        raisedAt: at(-1.5),
      }),
      task("item:2", "Pick a venue for the offsite", "needs_you", {
        raisedAt: at(-26),
      }),
      task("task:3", "Draft the Q4 board summary", "being_handled", {
        raisedAt: at(-4),
      }),
      task("item:4", "Confirm the dentist on Tuesday", "done", {
        raisedAt: at(-5),
        doneAt: at(-0.5),
      }),
    ],
    counts: { needsYou: 2, beingHandled: 1, done: 1, now: 0 },
    nextCursor: null,
  },
  [`${ORG}/routines`]: { routines: [], nextCursor: null },
  [`${ORG}/goals`]: { goals: [], nextCursor: null },
};

window.fetch = (async (input: RequestInfo | URL) => {
  const path = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  ).pathname;
  const body = answers[path] ?? cosApi(path);
  return body === undefined
    ? Response.json({ detail: "Not here." }, { status: 404 })
    : Response.json(body);
}) as typeof fetch;

queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
setCurrentOrganization("default");
queryClient.setQueryData(deploymentKeys.capabilities(), {
  dataChanged: [],
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  eventWakeUps: true,
});
queryClient.setQueryData(pluginKeys.forAgent(BOT), {
  tools: [
    { ref: "composio-gmail/GMAIL_FETCH_EMAILS", description: "", read: true },
  ],
  skills: [],
});

const status = CHIEF_OF_STAFF_CALLS.find((call) => call.id === "call-status");

function Page({ children }: { children: ReactNode }) {
  return (
    <main className="min-h-svh bg-background text-foreground" data-page="ready">
      {children}
    </main>
  );
}

const rootRoute = createRootRoute({ component: Outlet });
const page = (path: string, component: () => ReactNode) =>
  createRoute({ getParentRoute: () => rootRoute, path, component });
const router = createRouter({
  routeTree: rootRoute.addChildren([
    page("/chief-of-staff/settings", () => (
      <Page>
        <ChiefOfStaffSettingsPage />
        <div data-screen="schedule">
          <ChiefOfStaffScheduleScreen />
        </div>
        {status ? (
          <div
            className="mx-auto w-full max-w-3xl px-4 pb-8"
            data-screen="status-card"
          >
            <SettingsToolCall
              args={JSON.stringify(status.args)}
              name="mcp__openbot-settings__manage_chief_of_staff"
              result={status.result}
            />
          </div>
        ) : null}
      </Page>
    )),
    page("/chief-of-staff/tasks", () => (
      <Page>
        <ChiefOfStaffTasksTab />
      </Page>
    )),
    page("/chief-of-staff/activity", () => (
      <Page>
        <ChiefOfStaffActivityScreen />
      </Page>
    )),
    page("/bots/$agentId/proactivity", () => (
      <Page>
        <BotPage agentId={BOT} tab="proactivity">
          {(agent) => <ProactivityTab agent={agent} />}
        </BotPage>
      </Page>
    )),
  ]),
  history: createMemoryHistory({
    initialEntries: [
      view === "bot"
        ? `/bots/${BOT}/proactivity`
        : view === "tasks" || view === "activity"
          ? `/chief-of-staff/${view}`
          : "/chief-of-staff/settings",
    ],
  }),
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
