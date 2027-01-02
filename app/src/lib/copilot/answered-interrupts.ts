import type { Message } from "@ag-ui/core";
import {
  botRaisedInterrupts,
  expired,
  type HeldInterrupt,
  type InterruptAnswer,
} from "@/lib/copilot/bot-raised-interrupts";
import { isWaitingForPerson } from "./approval-context";
import { UNANSWERED } from "./repair-history";
import { serverOwnedInterrupt } from "./server-owned-interrupts";

/**
 * A RUN THAT ANSWERS A CALL THE AGENT HOLDS AS A WAIT SAYS SO, IN ITS `resume`.
 *
 * A step that stops on the person (a take-over, a secret, a sign-in) ends its run on an AG-UI
 * interrupt, which the agent keeps as pending. The agent refuses its next run before anything leaves
 * the browser unless that run's `resume` names every one it holds ("Thread has 1 pending interrupt(s)
 * not addressed by resume"): the AG-UI client's own check, in `onInitialize`. Found on staging: a job's
 * take-over ended without a hand-back, the conversation was opened again, and its Resume task refused
 * on exactly that, because the run it started carried the call's answer in its messages and no
 * `resume` at all.
 *
 * So a run that answers such a call names it, the way the server's own carry-on does (its turn input
 * gives `resume: [{ interruptId: <the call>, status: "resolved", payload: <the answer> }]`), and the
 * way AG-UI's interrupts say a run goes on from a wait (docs.ag-ui.com/concepts/interrupts). One whose
 * time is over can only be let go (`cancelled`), as the client insists.
 */

/** The text of a tool message, as far as a wait's answer goes. */
function textOf(message: Extract<Message, { role: "tool" }>): string {
  return typeof message.content === "string"
    ? message.content
    : message.content
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("");
}

/**
 * Whether a tool message is a real answer: not the SDK's stand-in, nor a step still held for the
 * person, nor the repair's "no result came back" (`UNANSWERED`). The repair writes that for every call
 * with no answer before a run goes out; it is what the model reads, never anyone's answer to a wait.
 */
function isAnswer(content: string): boolean {
  if (content.trim() === "Forwarded to client") return false;
  if (content === UNANSWERED) return false;
  try {
    const parsed: unknown = JSON.parse(content);
    return parsed !== "Forwarded to client" && !isWaitingForPerson(parsed);
  } catch {
    return true;
  }
}

/** The answer the conversation holds for a call, or nothing while it has none. */
function answerIn(
  messages: readonly Message[],
  toolCallId: string,
): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "tool" || message.toolCallId !== toolCallId) continue;
    const content = textOf(message);
    if (isAnswer(content)) return content;
  }
  return undefined;
}

/**
 * The `resume` entries for every wait the agent holds whose call the conversation now answers: each
 * resolved with that answer, or cancelled once its time is over. Waits with no answer here are left
 * out; they are the caller's to answer or let go.
 */
export function resumeForAnsweredCalls(
  pending: readonly HeldInterrupt[],
  messages: readonly Message[],
  now = new Date(),
): InterruptAnswer[] {
  return pending.flatMap((interrupt): InterruptAnswer[] => {
    const answer = answerIn(messages, interrupt.toolCallId ?? interrupt.id);
    if (answer === undefined) return [];
    return expired(interrupt, now)
      ? [{ interruptId: interrupt.id, status: "cancelled" }]
      : [{ interruptId: interrupt.id, status: "resolved", payload: answer }];
  });
}

/**
 * The waits the Bot raised itself that nothing in the conversation answers, leaving out the call
 * `except` names (the one the caller is about to answer).
 *
 * THE PERSON'S TO DECIDE, NEVER THIS APP'S. AG-UI takes no partial resume: a run must name every wait
 * the agent holds, and `cancelled` means the person gave up on it (docs.ag-ui.com/concepts/interrupts).
 * So a run that answers one call while the Bot still asks something else of the person is not
 * started: the Bot's question stays open on its own card, and the person answers it first.
 */
export function unansweredBotWaits(
  agent: {
    pendingInterrupts?: HeldInterrupt[];
    messages: readonly Message[];
  },
  except?: string,
): HeldInterrupt[] {
  return botRaisedInterrupts(agent.pendingInterrupts ?? []).filter(
    (interrupt) => {
      const call = interrupt.toolCallId ?? interrupt.id;
      return call !== except && answerIn(agent.messages, call) === undefined;
    },
  );
}

/**
 * What a run that answers calls in `messages` starts with: the `resume` naming each wait those
 * answers address. Any other wait the server owns is let go of on the agent first, as before the
 * person's own message (`releaseServerOwnedInterrupts`): the server carries those on itself. A wait
 * the Bot raised that nothing answers is never named here; see `unansweredBotWaits`.
 */
export function answeringRunInput(agent: {
  pendingInterrupts?: HeldInterrupt[];
  messages: readonly Message[];
}): { resume: InterruptAnswer[] } {
  const pending = agent.pendingInterrupts ?? [];
  const resume = resumeForAnsweredCalls(pending, agent.messages);
  const named = new Set(resume.map((answer) => answer.interruptId));
  const kept = pending.filter(
    (interrupt) => named.has(interrupt.id) || !serverOwnedInterrupt(interrupt),
  );
  if (agent.pendingInterrupts && kept.length !== pending.length)
    agent.pendingInterrupts = kept;
  return { resume };
}
