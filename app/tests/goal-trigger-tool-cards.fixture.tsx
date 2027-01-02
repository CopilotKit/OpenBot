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
import {
  AFTER,
  BEFORE,
  CALLS,
  CHANGES,
  GOAL,
  hearing,
  storefront,
} from "./goal-trigger-tool-cards.calls";

/**
 * The Routines app's cards for what starts a person's goals (`update_trigger`, `run_trigger_sample`,
 * `list_github_event_sources`, `disconnect_github_events`), in every state a conversation draws them
 * in, as a page of its own for goal-trigger-tool-cards.test.tsx to bundle and load in a real browser.
 *
 * Each is drawn the way the transcript draws it, by the call's name, arguments and result
 * (goal-trigger-tool-cards.calls.ts). A call waiting on the person is the approval card the transcript draws in its
 * place (`InlineApproval`), with the preview the server worked out (`prepareRoutineOperationCall`).
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});

/** The calls waiting on the person, as the approval gate stored them: ref, arguments and preview. */
const WAITING = [
  {
    id: "approval-update-trigger",
    action: {
      botId: "bot-scout",
      toolRef: "routines/update_trigger",
      effect: "write",
      scope: "routines",
      threadId: "thread-triggers",
      toolCallId: "call-update-trigger-waiting",
      args: { goalId: GOAL.id, id: "trigger-github" },
      target: {
        serverId: "routines",
        toolName: "update_trigger",
        effect: "write",
        change: {
          subject: { kind: "trigger", name: GOAL.title },
          before: { kind: "github", listensFor: BEFORE },
          after: { kind: "github", listensFor: AFTER },
          summary:
            'Change what the GitHub trigger on "Triage new issues" listens for.',
          changes: CHANGES,
        },
      },
      policy: {
        behaviour: "ask",
        source: "default",
        reason:
          "Nobody asked for this in a conversation, so changes to what starts your goals ask you every time.",
      },
    },
  },
  {
    id: "approval-trigger-sample",
    action: {
      botId: "bot-scout",
      toolRef: "routines/run_trigger_sample",
      effect: "write",
      scope: "routines",
      threadId: "thread-triggers",
      toolCallId: "call-trigger-sample-waiting",
      args: { goalId: GOAL.id, id: "trigger-github" },
      target: {
        serverId: "routines",
        toolName: "run_trigger_sample",
        effect: "write",
        change: {
          subject: { kind: "trigger", name: GOAL.title },
          before: { trigger: "trigger-github" },
          after: { trigger: "trigger-github", sample: "now" },
          summary:
            "Run a sample of the GitHub trigger now, for real. The goal starts as if the trigger had received this event, and its Bot can post and take actions.",
          changes: [
            {
              label: "Sample event",
              before: null,
              after: "issues.opened",
            },
            {
              label: "What it does",
              before: null,
              after: "Label each new issue and reply with next steps.",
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
    id: "approval-disconnect-github",
    action: {
      botId: "bot-scout",
      toolRef: "routines/disconnect_github_events",
      effect: "write",
      scope: "routines",
      threadId: "thread-triggers",
      toolCallId: "call-disconnect-github-waiting",
      args: { id: storefront.id },
      target: {
        serverId: "routines",
        toolName: "disconnect_github_events",
        effect: "write",
        change: {
          subject: { kind: "repository", name: storefront.repository },
          before: { repository: storefront, goals: hearing },
          after: null,
          summary:
            "Stop acme/storefront's events reaching your goals, and retire its webhook secret.",
        },
      },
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
