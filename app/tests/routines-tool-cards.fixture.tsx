import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { SettingsToolCall } from "@/components/settings-tools/settings-tool-card";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { CALLS, deletion } from "./routines-tool-cards.calls";

/**
 * The Routines app's cards for the tools that do what a Routines screen does (`run_routine`,
 * `delete_goal`, `list_check_ins`, `update_check_in`, `delete_check_in`), in every state a
 * conversation draws them in, as a page of its own for routines-tool-cards.test.tsx to bundle and
 * load in a real browser.
 *
 * Each is drawn the way the transcript draws it, by the call's name, arguments and result
 * (routines-tool-cards.calls.ts). A delete waiting on the person is the approval card the transcript draws in its
 * place (`InlineApproval`), from the approvals API as the server answers it, with the preview the
 * server worked out.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});

/** The calls waiting on the person, as the approval gate stored them: ref, arguments and preview. */
const WAITING = [
  {
    id: "approval-run-routine",
    action: {
      botId: "bot-scout",
      toolRef: "routines/run_routine",
      effect: "write",
      scope: "routines",
      threadId: "thread-routines",
      toolCallId: "call-run-routine-waiting",
      args: { id: "routine-brief" },
      target: {
        serverId: "routines",
        toolName: "run_routine",
        effect: "write",
        // As `prepareRoutineOperationCall` works it out: the run, and what it does, nothing before it.
        change: {
          subject: { kind: "routine", name: "Morning brief" },
          before: { routine: "routine-brief" },
          after: { routine: "routine-brief", run: "now" },
          summary:
            'Run "Morning brief" now, for real. Scout does the work and can post and take actions.',
          changes: [
            {
              label: "What it does",
              before: null,
              after:
                "Summarize my unread mail and the meetings on my calendar today, and flag anything that needs an answer before noon.",
            },
            {
              label: "Where it posts",
              before: null,
              after: "Morning briefings",
            },
          ],
        },
      },
      policy: {
        behaviour: "ask",
        source: "default",
        reason: "You asked to review changes before they happen.",
      },
    },
  },
  {
    id: "approval-delete-goal",
    action: {
      botId: "bot-scout",
      toolRef: "routines/delete_goal",
      effect: "write",
      scope: "routines",
      threadId: "thread-routines",
      toolCallId: "call-delete-goal-waiting",
      args: { id: "goal-notes" },
      target: {
        serverId: "routines",
        toolName: "delete_goal",
        effect: "write",
        change: {
          subject: { kind: "goal", name: "Keep the release notes current" },
          before: deletion,
          after: null,
          summary:
            'Delete the goal "Keep the release notes current", with its 2 triggers and 1 schedule. It stops for good, with its runs.',
        },
      },
      // As the gate stores an ask that comes every time: closed, so no standing answer is offered.
      policy: {
        behaviour: "ask",
        source: "safety",
        kind: "security_settings",
        closed: true,
        reason: "You can't undo this, so OpenBot asks you every time.",
      },
    },
  },
  {
    id: "approval-delete-check-in",
    action: {
      botId: "bot-scout",
      toolRef: "routines/delete_check_in",
      effect: "write",
      scope: "routines",
      threadId: "thread-routines",
      toolCallId: "call-delete-check-in-waiting",
      args: { id: "check-in-vendor" },
      target: {
        serverId: "routines",
        toolName: "delete_check_in",
        effect: "write",
        change: {
          subject: { kind: "checkIn", name: "Vendor renewal" },
          before: {
            id: "check-in-vendor",
            bot: { id: "bot-scout", name: "Scout" },
            subject: "Vendor renewal",
            focus: "Tell me when the vendor replies.",
            enabled: true,
            every: "Once a day",
          },
          after: null,
          summary:
            'Remove "Vendor renewal". Scout stops looking at this for good.',
        },
      },
      // As the gate stores an ask that comes every time: closed, so no standing answer is offered.
      policy: {
        behaviour: "ask",
        source: "safety",
        kind: "security_settings",
        closed: true,
        reason: "You can't undo this, so OpenBot asks you every time.",
      },
    },
  },
];

window.fetch = (async (input: unknown) =>
  approvalInboxResponse(input, { enabled: true, requests: WAITING }) ??
  new Response("{}", { status: 404 })) as unknown as typeof fetch;

function Page() {
  return (
    <main className="min-h-screen bg-background p-4 text-foreground">
      <section
        aria-label="Conversation"
        className="mx-auto flex w-full max-w-3xl flex-col gap-4"
      >
        {CALLS.map((call) => (
          <div data-part={call.part} key={call.part}>
            <SettingsToolCall
              args={JSON.stringify(call.args)}
              name={`mcp__routines__${call.tool}`}
              {...(call.result === undefined ? {} : { result: call.result })}
            />
          </div>
        ))}
        {WAITING.map((request) => (
          <div data-part={request.id} key={request.id}>
            <InlineApproval
              fallback={null}
              toolCallId={request.action.toolCallId}
            />
          </div>
        ))}
      </section>
    </main>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: Page }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
