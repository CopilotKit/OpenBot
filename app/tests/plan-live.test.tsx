import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { PLAN_SAVED, UPDATE_PLAN_TOOL } from "@openbot/shared/plan";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { PlanTool } from "@/lib/copilot/plan-tool";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A Bot's plan ticks on screen while the job runs, not only at the end.
 *
 * OpenBot Cloud, 2026-12-08: a person watched "0 of 6 done" for a 16-minute job that then ticked all
 * six at once. The Bot had sent no update in between (it is now reminded to: shared/plan-reminder.ts).
 * This pins the other half: an update the Bot does send, beside a command still running, shows at
 * once, through the real transcript, mid-turn.
 */

const originalFetch = globalThis.fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const approvals = approvalInboxResponse(url.pathname, { requests: [] });
      if (approvals) return approvals;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const STEPS = [
  "Read the handoff brief",
  "Clone the fork",
  "Apply the patches",
  "Run the smoke tests",
  "Build the worktrees",
  "Write it up",
];

const planAt = (done: number) =>
  JSON.stringify({
    steps: STEPS.map((step, index) => ({
      step,
      status:
        index < done ? "completed" : index === done ? "in_progress" : "pending",
    })),
  });

const START: Message[] = [
  {
    id: "u1",
    role: "user",
    content: "Internalize the handoff brief and get started.",
  },
  {
    id: "a1",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "p1",
        type: "function",
        function: { name: UPDATE_PLAN_TOOL, arguments: planAt(0) },
      },
    ],
  },
  { id: "t1", role: "tool", toolCallId: "p1", content: PLAN_SAVED },
];

/** A later step: the plan sent again beside a command that is still running. */
const TICKED: Message[] = [
  ...START,
  {
    id: "a2",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "p2",
        type: "function",
        function: { name: UPDATE_PLAN_TOOL, arguments: planAt(3) },
      },
      {
        id: "c2",
        type: "function",
        function: {
          name: "computer_run_command",
          arguments: JSON.stringify({ command: "sleep 100; cat /tmp/seq.txt" }),
        },
      },
    ],
  },
  { id: "t2", role: "tool", toolCallId: "p2", content: PLAN_SAVED },
];

function transcript(messages: Message[]) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ComputerTools />
        <PlanTool />
        <ChatTranscript busy messages={messages} restoring={false} />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

test("an update sent beside a command still running ticks the plan at once, as one checklist, mid-turn", async () => {
  const view = render(transcript(START));
  const plan = () => view.container.querySelectorAll('[data-slot="plan"]');
  await waitFor(() => expect(plan()[0]?.textContent).toContain("0 of 6 done"));

  view.rerender(transcript(TICKED));
  await waitFor(() => expect(plan()[0]?.textContent).toContain("3 of 6 done"));
  // One checklist, where the plan was first written: the update moves it, never adds a second.
  expect(plan()).toHaveLength(1);
  view.unmount();
});
