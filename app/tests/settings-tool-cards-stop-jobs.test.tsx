import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { type ReactNode, Suspense } from "react";
import { ApprovalBody } from "@/components/approvals/approval-body";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  JOBS,
  LEAD,
  NONE_RUNNING,
  STOP_ARGS,
  STOP_JOBS_CALLS,
  STOP_PREVIEW,
  subthreadOf,
} from "./settings-tool-cards-stop-jobs.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * "STOP EVERYTHING", ASKED OF A BOT (`stop_jobs`): ONE APPROVAL FOR THE SET, THEN EACH JOB AS THE STOP
 * LEFT IT.
 *
 * The new design's orchestrator rule: "For 'stop everything', the Bot lists the active jobs it can
 * stop in this chat. It asks once for that set." The approval card (the same body the dock and the
 * conversation's card draw) lists every job of the set, one row each, read live, so a job that
 * finished while the card waits says so. Once allowed, the chat card lists each job as the stop left
 * it, each a way into its subthread, from the tool's structured output alone, so a reload draws the
 * same. Both in today's design and the new one.
 *
 * Everything below the network is real: the transcript, the approval body and its lazy-loaded card
 * registry, the query cache and the router. The server is faked at the HTTP boundary, answering a
 * job's read as the API does.
 */

/** Where each job stands now, as its live read answers; a test sets it. */
let live: Record<string, string> = {};

const STATUS_OF: Record<string, string> = {
  accepted: "working",
  at_work: "working",
  waiting_for_you: "needs_input",
  succeeded: "ready_for_review",
  failed: "failed",
  stopped: "failed",
};

const NOW = "2027-01-01T10:00:00.000Z";

/** A job as the API's task read answers it. */
function apiTask(taskId: string) {
  const job = JOBS.find((one) => one.taskId === taskId);
  const jobState = live[taskId] ?? "at_work";
  const stopped = jobState === "stopped";
  return {
    id: taskId,
    botId: LEAD.id,
    conversationId: subthreadOf(taskId),
    threadId: `t-${taskId}`,
    title: job?.title ?? taskId,
    why: null,
    origin: "delegated",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    originConversationId: "c-main",
    agent: null,
    status: STATUS_OF[jobState],
    stopReason: null,
    failure: stopped ? "you stopped it" : null,
    failedAt: stopped ? NOW : null,
    stoppedAt: stopped ? NOW : null,
    workingSince: jobState === "at_work" ? NOW : null,
    tryingAgainAt: null,
    lastActivityAt: NOW,
    next: null,
    jobState,
    runNumber: 1,
    successRecord: null,
    resolvedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const ORG = "*/api/v2/organizations/:organizationId";
const server = setupServer(
  http.get(`${ORG}/tasks/:id`, ({ params }) =>
    JOBS.some((job) => job.taskId === params.id)
      ? HttpResponse.json({ task: apiTask(String(params.id)) })
      : HttpResponse.json(
          { title: "Not found.", status: 404, code: "NOT_FOUND" },
          { status: 404 },
        ),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  server.listen({ onUnhandledRequest: "bypass" });
});
beforeEach(() => {
  setCurrentOrganization("default");
  live = {};
});
afterEach(async () => {
  cleanup();
  queryClient.clear();
  await settleReactWork();
  delete document.documentElement.dataset.redesign;
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  await GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** Draw `page` at `/`, in the new design or today's, as the app's providers wrap it. */
function draw(page: () => ReactNode, redesign: boolean) {
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    redesign,
  );
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
  } satisfies DeploymentCapabilities);
  if (redesign) document.documentElement.dataset.redesign = "";
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: page }),
      createRoute({
        getParentRoute: () => root,
        path: "/channel/$channelId",
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** The calls in a conversation, each asked, called and answered, as history replays them. */
function messagesOf(calls: typeof STOP_JOBS_CALLS): Message[] {
  return calls.flatMap((call): Message[] => [
    { id: `${call.id}-ask`, role: "user", content: "Stop everything." },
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
    {
      id: `${call.id}-result`,
      role: "tool",
      toolCallId: call.id,
      content: call.result,
    },
  ]);
}

/** Each job row a part of the page draws: which job, what the row says of it, where it leads. */
const rowsOf = (part: Element) =>
  [...part.querySelectorAll<HTMLElement>("[data-stop-job]")].map((row) => ({
    job: row.getAttribute("data-stop-job"),
    state: row.getAttribute("data-stop-job-state"),
    href: row.querySelector("a[href]")?.getAttribute("href") ?? null,
  }));

const cardsOf = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>("[data-settings-card]"),
];

for (const redesign of [false, true])
  test(`once allowed, the card lists every job as the stop left it, each leading into its subthread (${redesign ? "new design" : "today's design"})`, async () => {
    live = {
      "task-signup": "stopped",
      "task-billing": "stopped",
      "task-notes": "succeeded",
    };
    const view = draw(
      () => (
        <ChatTranscript
          messages={messagesOf(STOP_JOBS_CALLS)}
          restoring={false}
          threadId="t-main"
        />
      ),
      redesign,
    );
    // A lazy card's first draw waits on its chunk: under load it took past the one-second default.
    await waitFor(
      () => {
        const [done] = cardsOf(view.container);
        expect(done?.querySelectorAll("[data-stop-job] a[href]").length).toBe(
          3,
        );
      },
      { timeout: 4_000 },
    );
    const [done, refused, unchanged] = cardsOf(view.container);
    if (!done || !refused || !unchanged) throw new Error("no cards");
    expect(done.getAttribute("data-state")).toBe("done");
    expect(rowsOf(done)).toEqual(
      JOBS.map((job, at) => ({
        job: job.taskId,
        state: at < 2 ? "stopped" : "already_over",
        href: `/channel/${subthreadOf(job.taskId)}`,
      })),
    );
    // Each row is a way into its job: a link in the new design's hand-off row, Open in today's.
    const ways = within(done).getAllByRole(redesign ? "link" : "button");
    expect(ways.map((way) => way.getAttribute("href"))).toEqual(
      JOBS.map((job) => `/channel/${subthreadOf(job.taskId)}`),
    );
    if (redesign)
      expect(done.querySelectorAll("[data-slot=hand-row]").length).toBe(3);

    // Refused in the server's own sentence, with no rows.
    expect(refused.getAttribute("data-state")).toBe("refused");
    expect(within(refused).getByRole("alert")).toBeTruthy();
    expect(refused.querySelector("[data-badge]")?.getAttribute("data-badge")).toBe(
      "negative",
    );
    expect(refused.querySelector("[data-stop-job]")).toBeNull();

    /*
     * FOUND ON STAGING: every job named had already ended, and the card read "Nothing was stopped"
     * under a red "Not changed" badge, in the alert's colour. Nothing went wrong: it is already as
     * asked. Told as a status in the neutral tone, never raised as an alert, with the server's
     * sentence and never its marker.
     */
    expect(unchanged.getAttribute("data-state")).toBe("unchanged");
    expect(within(unchanged).queryByRole("alert")).toBeNull();
    expect(within(unchanged).getByRole("status").textContent).toBe(
      NONE_RUNNING,
    );
    expect(
      unchanged.querySelector("[data-badge]")?.getAttribute("data-badge"),
    ).toBe("neutral");
    expect(unchanged.querySelector("[data-stop-job]")).toBeNull();
  });

/*
 * FOUND ON STAGING (1.5, build 347): once allowed, each job's line said what the card wrote down when
 * the stop was asked, not where the job stood. Each line reads its job's own record: still at work
 * until the stop lands on it, then Stopped, live, as the server's word that the job changed makes
 * the app read it again; and after a reload, the same.
 */
for (const redesign of [false, true])
  test(`once allowed, each job's line reads the job's own record: Stopped once the stop has landed, live (${redesign ? "new design" : "today's design"})`, async () => {
    live = {
      "task-signup": "at_work",
      "task-billing": "at_work",
      "task-notes": "succeeded",
    };
    const view = draw(
      () => (
        <ChatTranscript
          messages={messagesOf(STOP_JOBS_CALLS)}
          restoring={false}
          threadId="t-main"
        />
      ),
      redesign,
    );
    const standing = () =>
      [
        ...(cardsOf(view.container)[0]?.querySelectorAll<HTMLElement>(
          "[data-slot=stop-job-standing]",
        ) ?? []),
      ].map((line) => line.getAttribute("data-state"));
    await waitFor(
      () => expect(standing()).toEqual(["at_work", "at_work", "succeeded"]),
      { timeout: 4_000 },
    );
    // The stop lands on both; the server says the jobs changed, and the card reads them again.
    live = {
      "task-signup": "stopped",
      "task-billing": "stopped",
      "task-notes": "succeeded",
    };
    await queryClient.invalidateQueries({ queryKey: ["tasks"] });
    await waitFor(
      () => expect(standing()).toEqual(["stopped", "stopped", "succeeded"]),
      { timeout: 4_000 },
    );
  });

for (const redesign of [false, true])
  test(`the approval lists the whole set, read live, so a job that finished while it waits says so (${redesign ? "new design" : "today's design"})`, async () => {
    // The launch notes finished after the card was drawn: the preview still says Queued.
    live = {
      "task-signup": "at_work",
      "task-billing": "waiting_for_you",
      "task-notes": "succeeded",
    };
    const view = draw(
      () => (
        <Suspense fallback={null}>
          <ApprovalBody
            approval={{
              id: "approval-stop-jobs",
              status: "pending",
              action: {
                toolRef: "openbot-settings/stop_jobs",
                scope: "openbot-settings",
                args: STOP_ARGS,
                target: { change: STOP_PREVIEW },
              },
            }}
          />
        </Suspense>
      ),
      redesign,
    );
    await waitFor(
      () =>
        expect(rowsOf(view.container).map((row) => row.state)).toEqual([
          "at_work",
          "waiting_for_you",
          "succeeded",
        ]),
      { timeout: 4_000 },
    );
    expect(rowsOf(view.container).map((row) => row.job)).toEqual(
      JOBS.map((job) => job.taskId),
    );
    // Only the jobs still going show where they stand against Stopped.
    const arrows = [
      ...view.container.querySelectorAll<HTMLElement>("[data-stop-job]"),
    ].map((row) => row.querySelectorAll("[aria-label='changes to']").length);
    expect(arrows).toEqual([1, 1, 0]);
  });
