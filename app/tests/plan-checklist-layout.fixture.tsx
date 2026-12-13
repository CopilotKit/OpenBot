import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { PLAN_SAVED, UPDATE_PLAN_TOOL } from "@openbot/shared/plan";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { PlanTool } from "@/lib/copilot/plan-tool";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";

// The organization the fake server answers for, as every test starts in (tests/preload.ts).
setCurrentOrganization("default");

/**
 * A finished turn with a Bot's plan in it, as a page of its own for plan-checklist-layout.test.tsx to
 * bundle and load in a real browser: the transcript the app draws, through the renderers it
 * registers, from a conversation as a reload has it.
 *
 * Asked to draft replies to the week's customer emails, the Bot wrote a four-step plan, read the
 * inbox and ticked the first step. `?state=asking`: its last words ask the person which tone to use,
 * in plain words, so the job waits on them and its open steps stay open. `?state=answered`: its last
 * words are the final answer, so every open step is drawn done (plan-turns.ts, `tickedOnAnswer`).
 * `?state=cancelled`: it couldn't save the drafts and marked that step cancelled, which stays not
 * done after its answer while the open steps show done.
 */

const STEPS = [
  "Read this week's customer emails",
  "Pick the ones that need a reply",
  "Draft a reply to each",
  "Save the drafts in Gmail",
];

const planOf = (statuses: string[]) =>
  JSON.stringify({
    steps: STEPS.map((step, index) => ({ step, status: statuses[index] })),
  });

function call(
  index: number,
  calls: { id: string; name: string; args: string; result: string }[],
): Message[] {
  return [
    {
      id: `a-${index}`,
      role: "assistant",
      content: "",
      toolCalls: calls.map(({ id, name, args }) => ({
        id,
        type: "function",
        function: { name, arguments: args },
      })),
    },
    ...calls.map(
      ({ id, result }, at): Message => ({
        id: `t-${index}-${at}`,
        role: "tool",
        toolCallId: id,
        content: result,
      }),
    ),
  ];
}

const WORK: Message[] = [
  {
    id: "u1",
    role: "user",
    content: "Draft replies to this week's customer emails.",
  },
  // The plan rides with the first read, as the tool's description asks.
  ...call(1, [
    {
      id: "plan-1",
      name: UPDATE_PLAN_TOOL,
      args: planOf(["in_progress", "pending", "pending", "pending"]),
      result: PLAN_SAVED,
    },
    {
      id: "gmail-1",
      name: "mcp__composio-gmail__GMAIL_FETCH_EMAILS",
      args: JSON.stringify({ query: "label:customers newer_than:7d" }),
      result: '{"messages":[{"subject":"Invoice question"}]}',
    },
  ]),
  ...call(2, [
    {
      id: "plan-2",
      name: UPDATE_PLAN_TOOL,
      args: planOf(["completed", "in_progress", "pending", "pending"]),
      result: PLAN_SAVED,
    },
    {
      id: "gmail-2",
      name: "mcp__composio-gmail__GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
      args: JSON.stringify({ thread_id: "18c2f0a9" }),
      result: '{"messages":[{"subject":"Invoice question","snippet":"Hi"}]}',
    },
  ]),
];

const QUESTION =
  "Four of the twelve emails need a reply. Should the drafts be formal or casual?";
const ANSWER =
  "I drafted replies to the four customer emails that needed one and saved them in Gmail as drafts: Acme's invoice question, Lakeside's delivery date, Northwind's refund and Fabrikam's login trouble.";

const NOT_SAVED =
  "I drafted replies to the four customer emails that needed one. I didn't save them in Gmail, because it isn't connected, so the drafts are below.";

const state = new URLSearchParams(location.search).get("state") ?? "answered";
const messages: Message[] = [
  ...WORK,
  // `?state=cancelled`: the Bot couldn't save the drafts, and says so beside its next call.
  ...(state === "cancelled"
    ? call(3, [
        {
          id: "plan-3",
          name: UPDATE_PLAN_TOOL,
          args: planOf(["completed", "completed", "in_progress", "cancelled"]),
          result: PLAN_SAVED,
        },
        {
          id: "gmail-3",
          name: "mcp__composio-gmail__GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
          args: JSON.stringify({ thread_id: "18c2f0b1" }),
          result: '{"messages":[{"subject":"Refund","snippet":"Hello"}]}',
        },
      ])
    : []),
  {
    id: "last",
    role: "assistant",
    content:
      state === "asking"
        ? QUESTION
        : state === "cancelled"
          ? NOT_SAVED
          : ANSWER,
  },
];

/** The server, as far as this conversation asks it anything. */
const realFetch = window.fetch.bind(window);
window.fetch = (async (
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
) => {
  const url = new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
    location.origin,
  );
  const approvals = approvalInboxResponse(url.pathname, {
    enabled: false,
    requests: [],
    rules: [],
    teamRules: [],
    questions: [],
  });
  if (approvals) return approvals;
  if (url.origin === location.origin)
    return Response.json({ error: "not served" }, { status: 404 });
  return realFetch(input, init);
}) as typeof fetch;

function Page() {
  return (
    <main className="bg-background text-foreground" data-state={state}>
      <QueryClientProvider client={queryClient}>
        <CopilotKitProvider runtimeUrl="/api/copilotkit">
          <ComputerTools />
          <PlanTool />
          <section aria-label="Conversation" className="flex min-w-0 flex-col">
            <ChatTranscript
              busy={false}
              messages={messages}
              restoring={false}
            />
          </section>
        </CopilotKitProvider>
      </QueryClientProvider>
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Page />);
