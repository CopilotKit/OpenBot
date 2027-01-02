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
import {
  FOLLOW_UP_TOOL,
  taskReportMessageId,
} from "@openbot/shared/orchestration";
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
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { OrchestrationTools } from "@/lib/copilot/orchestration-tools";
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
import { apiTask, handedOut, type Job } from "./job-reports.data";
import { settleReactWork } from "./settle-react-work";

/**
 * MORE FOR A JOB THAT FINISHED IS THAT JOB'S NEXT RUN, ON ITS OWN CARD.
 *
 * SEEN ON STAGING (2 Jan 2027): after a draft job had finished, "Also add a second line to that draft"
 * drew a new job's card, "Checks again: Draft the ... email", at run 1, and under the Bot's "I'm
 * passing that on" its refused follow_up's "Nothing passed on". The server now passes more the person
 * asks for on to the finished job itself, as its next run under the same ID (Mike's R04), so the
 * follow_up's answer names that job. Here the new design's main chat draws what the server answers: the
 * job's own row, at work again, and no new job, no "Checks again" and no refused line; the same after
 * the job finishes its second run, and on a reload.
 *
 * Everything below the network is real: the transcript, the Bot's `delegate` and `follow_up`
 * renderers, the query cache and the router. The server is faked at the HTTP boundary, answering as
 * the API does.
 */

const DRAFT: Job = {
  id: "task-draft",
  title: "Draft the launch email",
  thread: "c-draft",
  status: "ready_for_review",
};
const MORE = "Also add a second line saying the doors open at seven.";

/** Where the job stands as the API answers it: at work on its second run, or done with it. */
let standing: "at_work" | "succeeded" = "at_work";

const server = setupServer(
  http.get("*/api/v2/organizations/:organizationId/tasks/:id", ({ params }) =>
    params.id === DRAFT.id
      ? HttpResponse.json({
          task: {
            ...apiTask(DRAFT),
            status: standing === "at_work" ? "working" : "ready_for_review",
            workingSince:
              standing === "at_work" ? "2027-01-02T13:57:22.000Z" : null,
            jobState: standing,
            runNumber: 2,
          },
        })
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
  standing = "at_work";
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

/** The job handed out and finished, then the person's more for it, passed on as the server answers. */
function conversation(): Message[] {
  return [
    ...handedOut(DRAFT, "Draft the launch email, draft only."),
    {
      id: taskReportMessageId("result", DRAFT.id, "run-1"),
      role: "assistant",
      content: "The draft is saved in Gmail, not sent.",
    },
    { id: "u-more", role: "user", content: MORE },
    {
      id: "a-more",
      role: "assistant",
      content: "I'm passing that on to the draft job.",
      toolCalls: [
        {
          id: "call-more",
          type: "function",
          function: {
            name: FOLLOW_UP_TOOL,
            arguments: JSON.stringify({ task: DRAFT.id, message: MORE }),
          },
        },
      ],
    },
    {
      id: "r-more",
      role: "tool",
      toolCallId: "call-more",
      content: JSON.stringify({
        taskId: DRAFT.id,
        channelId: DRAFT.thread,
        title: DRAFT.title,
        message: MORE,
        delivery: "new_turn",
        next: "Sent: the task carries on with it now.",
      }),
    },
  ];
}

function draw(messages: Message[]) {
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), true);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
  } satisfies DeploymentCapabilities);
  document.documentElement.dataset.redesign = "";
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => (
          <ChatTranscript
            mainChat
            messages={messages}
            restoring={false}
            threadId="t"
          />
        ),
      }),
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
        <OrchestrationTools />
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** What the chat draws for the job: its rows, where each leads, and any line a new job or a refusal draws. */
function drawn() {
  const rows = [...document.querySelectorAll("[data-slot=hand-row]")];
  return {
    rows: rows.map((row) => ({
      state: row.getAttribute("data-state"),
      to:
        row
          .querySelector("a[data-slot=hand-row-link]")
          ?.getAttribute("href") ?? null,
    })),
    checksAgain: document.querySelectorAll("[data-slot=hand-follows]").length,
    startedItsNextTurn: document.querySelectorAll(
      "[data-slot=follow-up-new-turn]",
    ).length,
    // The refused follow_up's line: the words are what's under test, the contradiction seen live.
    nothingPassedOn: document.body.textContent?.includes("Nothing passed on"),
  };
}

const AT_WORK = {
  // The hand-off's row and the follow_up's are both the one job, at work again, leading to its thread.
  rows: [
    { state: "working", to: `/channel/${DRAFT.thread}` },
    { state: "working", to: `/channel/${DRAFT.thread}` },
  ],
  checksAgain: 0,
  startedItsNextTurn: 1,
  nothingPassedOn: false,
};

test(
  "more for a finished job draws that job's own card at work again, with no new job, no Checks again and no refused line, live and on a reload",
  async () => {
    draw(conversation());
    await waitFor(() => expect(drawn()).toEqual(AT_WORK), { timeout: 15_000 });

    // Opened again: drawn fresh from history, with nothing cached.
    cleanup();
    queryClient.clear();
    await settleReactWork();
    draw(conversation());
    await waitFor(() => expect(drawn()).toEqual(AT_WORK), { timeout: 15_000 });
  },
  30_000,
);

test(
  "once its second run is done, the job's links go as a finished job's do, and still no new job is drawn",
  async () => {
    standing = "succeeded";
    draw(conversation());
    await waitFor(
      () =>
        expect(drawn()).toEqual({
          rows: [],
          checksAgain: 0,
          startedItsNextTurn: 1,
          nothingPassedOn: false,
        }),
      { timeout: 15_000 },
    );
  },
  30_000,
);
