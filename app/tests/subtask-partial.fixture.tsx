import type { Message } from "@ag-ui/core";
import {
  CopilotChatConfigurationProvider,
  CopilotKitProvider,
} from "@copilotkit/react-core/v2";
import { SUBAGENT_TOOL } from "@openbot/shared/subagent";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A finished turn where the Bot gave parts of the work to subtasks, one for each way a subtask can
 * end, for subtask-partial-browser.test.ts to bundle and load in a real browser. Drawn as a reopened
 * conversation is, from the messages the server keeps; each subtask's own thread is served by the
 * test (three model steps), except the one that never started. `?theme=dark` draws it in the dark
 * theme. Every row names how it ended and its model steps; only the two that never ran have none.
 */
setCurrentOrganization("default");
if (new URLSearchParams(location.search).get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}

/** The conversation the subtasks were started in (`PARENT_THREAD` in the test, which serves them). */
const PARENT_THREAD = "0193c2a1-5b7e-8f00-9a11-2b3c4d5e6f00";

const thread = (n: number) => `0193c2a1-5b7e-8f00-9a11-2b3c4d5e6f${n}`;

const NOTE =
  "No card is shown to the person for this. Where it says a card offers a step or a button, don't point the person to a card or a button: tell them the step in words, with this link to where they take it in OpenBot: https://openbot.example.com.";

const STOPPED = JSON.stringify({
  status: "stopped",
  reason: "stop_requested",
  message: "Run stopped by user",
});

/** Each part: what it was asked, and the answer its call was given. */
const PARTS: { task: string; result: string; bot?: string }[][] = [
  [
    {
      task: "Closed-lost deals June to August: read each deal's loss reason, notes and the last emails.",
      result: JSON.stringify({
        answer:
          "| Deal | Why |\n| --- | --- |\n| Northwind Traders | No response after the proposal |\n\nNot read: Tailspin Toys, Wingtip Supply.",
        threadId: thread(71),
        steps: 50,
        partial: true,
        limit: "tool_calls",
        modelSteps: 12,
        next: "This answer is partial.",
      }),
    },
    {
      task: "Closed-lost deals September to November: read each deal's loss reason and notes.",
      result: JSON.stringify({
        answer: "| Deal | Why |\n| --- | --- |\n| Contoso | Price |",
        threadId: thread(72),
        steps: 6,
        modelSteps: 4,
      }),
    },
    {
      task: "Say which quarter has the most closed-lost deals in the list above.",
      result: JSON.stringify({
        answer: "The third quarter.",
        threadId: thread(73),
        worked: "Answered directly",
      }),
    },
  ],
  [
    {
      task: "Read the Fabrikam deal's notes and say why it was lost.",
      result: JSON.stringify({
        error: "The subagent did not finish: The model could not be reached.",
        threadId: thread(74),
        steps: 9,
        modelSteps: 7,
      }),
    },
    {
      task: "Email the Contoso owner to ask what price would have won it.",
      result: JSON.stringify({
        handedBack: {
          tool: "mcp__gmail__send_email",
          args: { to: "owner@contoso.example" },
          reason: "This action is waiting for your approval.",
        },
        next: "Call it yourself.",
        threadId: thread(75),
        steps: 3,
        modelSteps: 2,
      }),
    },
    {
      task: "Read the Tailspin Toys deal's last emails.",
      result: STOPPED,
    },
  ],
  [
    // Stopped before it began: the test serves no thread for it (`NOT_STARTED`, part-7).
    { task: "Read the Wingtip Supply deal's last emails.", result: STOPPED },
    {
      task: "Read the Northwind Traders deal's call notes.",
      result: JSON.stringify({
        status: "error",
        reason: "missing_terminal_event",
        message:
          "The Bot stopped part way because OpenBot restarted. Ask the Bot to carry on.",
      }),
    },
    // A real block: the person's leave to share the work with another person's Bot said no.
    {
      task: "Read the Adventure Works deal's notes.",
      bot: "Field Desk",
      result:
        "Refused. No subagent was started (blocked): the work was not given to Field Desk",
    },
  ],
  /*
   * NOT STARTED, NEVER BLOCKED (EBNX14): OpenBot's own rules and limits declined these, each said in
   * the muted colour with its reason, and one from a server before the codes says only Not started.
   */
  [
    {
      task: "Loss review deals 18 to 36: read the missing evidence in the existing workspace.",
      result:
        "Refused. No subagent was started (one-round): this task has already had a round of subagents. Start another only for a part that needs their answers, and say in needs what it needs from them; otherwise finish the work yourself in this conversation.",
    },
    {
      task: "Loss review deals 36 to 54: read the missing evidence in the existing workspace.",
      result:
        "Refused. No subagent was started: this task has already had a round of subagents. Start another only for a part that needs their answers, and say in needs what it needs from them; otherwise finish the work yourself in this conversation.",
    },
    {
      task: "Read the Litware deal's call notes.",
      result:
        "Refused. No subagent was started (task-cap): this task has started 6 subagents, the most one task may. Do the rest yourself in this conversation.",
    },
    {
      task: "Read the Proseware deal's notes on another model.",
      result:
        "Refused. No subagent was started (unknown-model): gpt-9 isn't one of the models connected here.",
    },
  ],
  [
    {
      task: "Closed-lost deals in May: read each deal's loss reason.",
      // Stored before every ending named its model steps: counted in its thread.
      result: JSON.stringify({
        answer: "No deals were lost in May.",
        threadId: thread(80),
        steps: 9,
      }),
    },
    {
      task: "Ask Field Desk which of these deals its team followed up.",
      bot: "Field Desk",
      result: JSON.stringify({
        answer: "Field Desk followed up Contoso and Fabrikam.",
        threadId: thread(81),
        steps: 8,
        modelSteps: 5,
        bot: "Field Desk",
      }),
    },
    {
      task: "Closed-lost deals in December so far: read each deal's loss reason.",
      // The candidate's case: the card's note as the answer's own last field.
      result: JSON.stringify({
        answer: "Litware: lost on timing.",
        threadId: thread(82),
        steps: 31,
        modelSteps: 6,
        partial: true,
        next: "This answer is partial.",
        openbot_note: NOTE,
      }),
    },
  ],
  [
    {
      task: "Summarise the loss reasons as a chart.",
      result: JSON.stringify({ report: "Timing, price, build-versus-buy." }),
    },
  ],
];

let n = 0;
const messages: Message[] = [
  {
    id: "asked",
    role: "user",
    content:
      "Review every closed-lost deal from June to November and tell me why we lost each one.",
  },
  ...PARTS.flatMap((group, index): Message[] => {
    const calls = group.map((part) => ({ ...part, id: `part-${++n}` }));
    return [
      {
        id: `split-${index}`,
        role: "assistant",
        content: "",
        toolCalls: calls.map((call) => ({
          id: call.id,
          type: "function" as const,
          function: {
            name: SUBAGENT_TOOL,
            arguments: JSON.stringify({
              task: call.task,
              answer: "A table: deal, why it was lost.",
              ...(call.bot ? { bot: call.bot } : {}),
            }),
          },
        })),
      },
      ...calls.map(
        (call): Message => ({
          id: `${call.id}-result`,
          role: "tool",
          toolCallId: call.id,
          content: call.result,
        }),
      ),
      {
        id: `said-${index}`,
        role: "assistant",
        content: `Group ${index + 1} of the deals is back.`,
      },
    ];
  }),
];

// Watched, so the test's `still(page)` waits for each row's read of its thread (./watched-query-client).
const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <CopilotChatConfigurationProvider
          agentId="general-assistant"
          threadId={PARENT_THREAD}
        >
          <TooltipProvider>
            <div className="flex min-h-svh flex-col bg-background text-foreground">
              <ChatTranscript
                busy={false}
                messages={messages}
                restoring={false}
              />
            </div>
          </TooltipProvider>
        </CopilotChatConfigurationProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
