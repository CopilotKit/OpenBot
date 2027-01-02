import type { Message, ToolCall } from "@ag-ui/core";
import {
  awaitHandoff,
  forgetHandoff,
  hasActiveHandoff,
  type PendingHandoff,
} from "@/lib/computers/handoff";
import { newId } from "@/lib/new-id";
import { answeringRunInput, unansweredBotWaits } from "./answered-interrupts";
import type { HeldInterrupt, InterruptAnswer } from "./bot-raised-interrupts";
import { repairUnansweredToolCalls } from "./repair-history";

export type HandoffAgent = {
  messages: Message[];
  isRunning: boolean;
  setMessages: (messages: Message[]) => void;
  /** The waits the agent holds from the run that stopped on the person (AG-UI interrupts). */
  pendingInterrupts?: HeldInterrupt[];
};

/** What the run that carries a resumed task on is started with: its `resume`, when it answers a wait. */
export type HandoffRunInput = { resume?: InterruptAnswer[] };

/**
 * A tool result as text. AG-UI 1.0 lets a tool message carry content parts as well as a string;
 * the placeholders and transport failures this file looks for are only ever text.
 */
function toolText(message: Extract<Message, { role: "tool" }>): string {
  return typeof message.content === "string"
    ? message.content
    : message.content
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("");
}

/** These are transport placeholders / retryable transport failures, never accepted results. */
function needsAnswer(message: Message): boolean {
  if (message.role !== "tool") return false;
  const content = toolText(message);
  if (content.trim() === "Forwarded to client") return true;
  try {
    const result: unknown = JSON.parse(content);
    if (result === "Forwarded to client") return true;
    return Boolean(
      result &&
        typeof result === "object" &&
        "ok" in result &&
        result.ok === false &&
        (("reconnecting" in result && result.reconnecting === true) ||
          ("snapshotRequired" in result && result.snapshotRequired === true)),
    );
  } catch {
    return false;
  }
}

export function findPendingTool(
  messages: Message[],
  pending: PendingHandoff,
): ToolCall | null {
  const call = messages
    .flatMap((message) =>
      message.role === "assistant" ? (message.toolCalls ?? []) : [],
    )
    .find(
      (tool) =>
        tool.id === pending.toolCallId &&
        [
          "computer_request_help",
          "computer_navigate",
          "computer_read",
          "computer_snapshot",
        ].includes(tool.function.name),
    );
  if (!call) return null;
  const accepted = messages.some(
    (message) =>
      message.role === "tool" &&
      message.toolCallId === call.id &&
      !needsAnswer(message),
  );
  return accepted ? null : call;
}

/**
 * Refuses, before anything changes, while the Bot still waits on the person for something other
 * than this call (`unansweredBotWaits`): the run would have to answer it too, and only the person can.
 * The conversation is left as it was, the take-over still there to resume once they have answered.
 */
function askedElsewhere(agent: HandoffAgent, pending: PendingHandoff) {
  if (unansweredBotWaits(agent, pending.toolCallId).length > 0)
    throw new Error(
      "Your Bot is waiting for your answer to something else. Answer it, then resume the task.",
    );
}

/**
 * Resume the restored call on its original channel agent; never add a new user task.
 *
 * The run that carries it on names the wait the agent holds for the call in its `resume`
 * (`answeringRunInput`): without it the agent refuses the run before it leaves the browser.
 *
 * ALREADY ANSWERED IS NOT A FAILURE. The server answers a take-over that ends without a hand-back
 * itself and carries the turn on. A call the conversation already answers has nothing left to
 * resume, and its card says how it ended: this returns quietly and forgets the request.
 */
export async function resumeHandoffTask(
  botId: string,
  pending: PendingHandoff,
  agent: HandoffAgent,
  run: (input: HandoffRunInput) => Promise<unknown>,
  signal?: AbortSignal,
) {
  const hasCall = agent.messages.some(
    (m) =>
      m.role === "assistant" &&
      m.toolCalls?.some((c) => c.id === pending.toolCallId),
  );
  if (!hasCall)
    throw new Error("The handoff's tool call is not in this conversation.");
  if (!findPendingTool(agent.messages, pending)) {
    forgetHandoff(botId, pending.requestId);
    return;
  }
  if (agent.isRunning || hasActiveHandoff(botId, pending.requestId))
    throw new Error("This task is already running.");
  askedElsewhere(agent, pending);
  const result = await awaitHandoff(botId, pending.requestId, signal);
  if (signal?.aborted) return;
  if (result.reconnecting || result.snapshotRequired)
    throw new Error(
      String(
        result.reason ?? "The computer could not be reached. Retry to resume.",
      ),
    );
  // Another handler/tab may have supplied the result while we waited. Keep accepted work accepted.
  if (!findPendingTool(agent.messages, pending)) return;
  askedElsewhere(agent, pending);
  const messages = agent.messages.filter(
    (m) =>
      !(
        m.role === "tool" &&
        m.toolCallId === pending.toolCallId &&
        needsAnswer(m)
      ),
  );
  const caller = messages.findIndex(
    (m) =>
      m.role === "assistant" &&
      m.toolCalls?.some((c) => c.id === pending.toolCallId),
  );
  messages.splice(caller + 1, 0, {
    id: newId(),
    role: "tool",
    toolCallId: pending.toolCallId,
    content: JSON.stringify(result),
  });
  agent.setMessages([...repairUnansweredToolCalls(messages)]);
  forgetHandoff(botId, pending.requestId);
  const { resume } = answeringRunInput(agent);
  await run(resume.length > 0 ? { resume } : {});
}
