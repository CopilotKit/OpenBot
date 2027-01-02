import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { approvalTitle } from "@openbot/shared/tool-name";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { type ReactNode, Suspense } from "react";
import { ApprovalBody } from "@/components/approvals/approval-body";
import { ApprovalDetails } from "@/components/approvals/waiting";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ApprovalRequest } from "@/lib/approvals";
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
import { settleReactWork } from "./settle-react-work";

/**
 * AN APPROVAL'S BODY NEVER SAYS ITS TITLE AGAIN, for every kind, wherever the card is drawn.
 *
 * FOUND IN THE END-TO-END TEST (1 Jan 2027): the stop-all card was headed "Stop 2 jobs in this
 * conversation", and its body opened "Stop 2 jobs in this conversation. What each finished stays
 * done". The title is the action's one phrase (`approvalTitle`, which the server's request subject
 * and every card read); the server's summary for the change opened with the same words. Two kinds,
 * each with the summary the server writes for it: stopping jobs (its own body, the job rows) and
 * setting up checks across Bots (the Chief of Staff's body). Each is drawn by the body the
 * conversation's card and the decision dock draw (`ApprovalBody`), and by the one Inbox, Tasks and
 * the waiting panel draw (`ApprovalDetails`).
 *
 * Everything below the network is real: the bodies and the lazy-loaded card registry, the query
 * cache and the router. The server is faked at the HTTP boundary, answering nothing a body reads.
 */

// It draws lazy-loaded bodies in a page of their own: a first chunk's load took seconds under load.
setDefaultTimeout(15_000);

const server = setupServer(
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  server.listen({ onUnhandledRequest: "bypass" });
  setCurrentOrganization("default");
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

const NOW = "2027-01-01T10:00:00.000Z";

/** An approval waiting on the person, for an OpenBot tool, with the preview the server wrote. */
function waiting(
  id: string,
  tool: string,
  args: Record<string, unknown>,
  change: Record<string, unknown>,
  reason: string,
): ApprovalRequest {
  return {
    id,
    status: "pending",
    createdAt: NOW,
    action: {
      botId: "bot-lead",
      toolRef: `openbot-settings/${tool}`,
      effect: "write",
      scope: "openbot-settings",
      threadId: "t-main",
      args,
      target: { change },
      policy: { behaviour: "ask", source: "tool", reason },
    },
  };
}

/** Stop everything: the server's preview for two jobs (stop-jobs.ts `summaryOf`). */
const STOP_ALL = waiting(
  "approval-stop-all",
  "stop_jobs",
  { tasks: ["task-signup", "task-billing"] },
  {
    before: { "task-signup": "at_work", "task-billing": "waiting_for_you" },
    after: { "task-signup": "stopped", "task-billing": "stopped" },
    pins: { tasks: ["task-billing", "task-signup"] },
    summary:
      "Stop 2 jobs in this conversation. Work they already finished stays done",
    changes: [
      { label: "Review the signup flow", before: "Working", after: "Stopped" },
      {
        label: "Check the billing emails",
        before: "Waiting for you",
        after: "Stopped",
      },
    ],
  },
  "This stops several jobs at once, so it asks you every time.",
);

/** Setting up checks across Bots: the server's preview (chief-of-staff.ts, `set_up`). */
const CHECKS_SET_UP = waiting(
  "approval-checks-set-up",
  "manage_chief_of_staff",
  { action: "set_up" },
  {
    before: { setUp: false, hasLooked: false },
    after: { setUp: true, intervalMinutes: 60, coverage: [] },
    summary:
      "Set up your checks across Bots: a new Bot of yours that hears from 2 of your Bots and can ask each of them what they found. The first look runs now, and what needs you comes to your Inbox.",
    changes: [
      { label: "Covers", before: null, after: "Scout, Launch Lead" },
      { label: "How often", before: null, after: "Every hour" },
    ],
    affected: "Only you. It is private to you.",
  },
  "Changes to your checks across Bots ask you first.",
);

/** What each kind adds once its title is left out. */
const ADDS: Record<string, string> = {
  [STOP_ALL.id]: "Work they already finished stays done",
  [CHECKS_SET_UP.id]: "A new Bot of yours that hears from 2 of your Bots",
};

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

/** The words a person reads in a body: what is drawn, spaced as separate lines. */
const readOf = (body: Element) =>
  [...body.querySelectorAll("p, dt, dd, span")]
    .map((part) => part.textContent ?? "")
    .join(" \n ")
    .replace(/\s+/g, " ");

const BODIES = {
  "the conversation's card and the dock": (request: ApprovalRequest) => (
    <ApprovalBody approval={request} pictures="row" />
  ),
  "Inbox, Tasks and the waiting panel": (request: ApprovalRequest) => (
    <ApprovalDetails request={request} />
  ),
};

for (const redesign of [false, true])
  for (const [where, Body] of Object.entries(BODIES))
    for (const request of [STOP_ALL, CHECKS_SET_UP])
      test(`${request.action.toolRef}'s body in ${where} never says its title again (${redesign ? "new design" : "today's design"})`, async () => {
        const title = approvalTitle(request.action);
        const view = draw(
          () => (
            <Suspense fallback={null}>
              <div data-testid="body">{Body(request)}</div>
            </Suspense>
          ),
          redesign,
        );
        // A lazy body's first draw waits on its chunk. What the summary adds is kept.
        await waitFor(
          () =>
            expect(readOf(view.getByTestId("body")).toLowerCase()).toContain(
              (ADDS[request.id] ?? "").toLowerCase(),
            ),
          { timeout: 4_000 },
        );
        const read = readOf(view.getByTestId("body"));
        expect(read.toLowerCase()).not.toContain(title.toLowerCase());
        // And it reads as its own sentence.
        expect(read).toContain(ADDS[request.id] ?? "");
      });
