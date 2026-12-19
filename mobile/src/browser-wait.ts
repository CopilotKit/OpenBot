/**
 * WHEN A BOT'S COMPUTER NEEDS THE PERSON, ON THE PHONE.
 *
 * A Bot's computer asks for a person in three ways. The Bot asks (`computer_request_help`). A step meets a page that
 * needs a person (a Cloudflare check, a visible challenge, a passkey), and the computer raises the request on that step
 * itself. Or the Bot asks for a value it must not see (`computer_request_secret`). Found in dogfooding (2026-12-16): a
 * Bot opened a payroll site behind a Cloudflare check, the computer asked the person to take over, and the phone's
 * conversation showed only "Worked through 2 steps". Nothing said the Bot was waiting on them.
 *
 * So the conversation reads the computer's control state (`getComputerControl`, the one state every view of the
 * computer shares) and draws what waits there as a card, as an approval waiting is drawn. It stays while the computer
 * says the request is open: it is read from the computer, not from the run, so it is there again when the conversation
 * is opened again. Once the request is over, one line under its step says what came of it, while it is still the
 * computer's last word on that step.
 *
 * Which conversation it belongs to is the web app's rule (app/src/lib/computers/browser-wait.ts `browserWaitStep`):
 * the one holding the step the request names (`toolCallId`); otherwise, for an open request a person didn't raise
 * themselves, the one whose last computer step has no answer yet. The phone draws no card of its own for the steps the
 * Bot asks with (`computer_request_help` and the rest), so unlike the web app it shows those too.
 *
 * Apart from the screen, so it is testable without React Native.
 */
import type {
  ComputerControl,
  ComputerControlRequest,
  ConversationMessage,
} from "./api/generated/model";
import type { LiveRuns } from "./live-run";
import type { KnownCalls } from "./run-steps";

/** A step of the conversation: its call's id, its tool's name where the conversation's runs said it, and whether it has an answer. */
export type WaitStep = {
  id: string;
  /** Other ids the conversation's messages may read the step back by: the message its answer came in. */
  alsoIds?: readonly string[];
  name?: string;
  answered: boolean;
};

/**
 * The conversation's steps, oldest first: each one read back (a `tool` message, by the id of the call it answered),
 * then each call the live runs carry, which are newer. A step is named where the runs carried its call (`known`); one
 * read back with no run to name it is still a step a request can name by id.
 */
export function waitStepsOf(
  /** The messages read, newest first, as the API answers. */
  read: readonly ConversationMessage[],
  runs: LiveRuns,
  known: KnownCalls,
): WaitStep[] {
  const live: WaitStep[] = runs.flatMap((run) =>
    run.tools.map((tool) => ({
      id: tool.id,
      ...(tool.resultId ? { alsoIds: [tool.resultId] } : {}),
      name: tool.name,
      answered: tool.answered,
    })),
  );
  const inRuns = new Set(
    live.flatMap((step) => [step.id, ...(step.alsoIds ?? [])]),
  );
  const readBack: WaitStep[] = [];
  for (let at = read.length - 1; at >= 0; at -= 1) {
    const message = read[at] as ConversationMessage;
    if (message.role !== "tool" || inRuns.has(message.id)) continue;
    const name = known.get(message.id)?.name;
    readBack.push({
      id: message.id,
      ...(name ? { name } : {}),
      answered: true,
    });
  }
  return [...readBack, ...live];
}

/** What the conversation draws for the computer's request. */
export type BrowserWait =
  | {
      state: "open";
      botId: string;
      /** The step it belongs to, where the conversation holds one. */
      toolCallId?: string;
      /** The request to cancel. Absent for a value the Bot asks for, which the person types on the Computer. */
      requestId?: string;
      /** What the Bot needs the person for. */
      reason?: string;
      /** A person holds the wheel now. */
      holding: boolean;
    }
  | {
      state: "ended";
      botId: string;
      /** The step the request named: the line goes under it. */
      toolCallId: string;
      ended: Ended;
      reason?: string;
    };

/** How a request ended, in a few words, and whether that was the person doing it. */
export type Ended = { title: string; done: boolean };

/** A request still waiting on the person: not answered yet, or answered by taking the wheel. */
export function requestOpen(
  request: Pick<ComputerControlRequest, "status"> | undefined,
): boolean {
  return request?.status === "waiting" || request?.status === "taken";
}

/**
 * What came of a request that is over, as the web app's card says it (`endedAs` in help-request-card.tsx). Undefined
 * for a status this app doesn't know: it draws nothing rather than guess.
 */
export function endedAs(status: string): Ended | undefined {
  switch (status) {
    case "completed":
      return { title: "Taken over and handed back", done: true };
    case "cancelled":
      return { title: "Nobody took over", done: false };
    case "expired":
      return { title: "Nobody took over in time", done: false };
    case "interrupted":
      return {
        title: "The computer stopped before this was done",
        done: false,
      };
    default:
      return undefined;
  }
}

/** The computer's steps: a tool of a Bot's computer is named `computer_*`. */
const isComputerStep = (name: string | undefined) =>
  Boolean(name?.startsWith("computer_"));

/** The Bot asking for a value it must not see, which the person types on the Computer. */
const SECRET_STEP = "computer_request_secret";

/** What the page asked for when it asked for a passkey, said after the reason where the reason doesn't (`waitingReason`). */
export const PASSKEY_NOTICE =
  "This page is asking for a passkey. A passkey on your own device can't be used here, so choose Try another way on the page to sign in with a password or a code.";

/**
 * What the Bot needs the person for: the request's reason, never a person's own take, whose reason is the app's words
 * for asking. With a passkey asked for since, that too. A copy of `waitingReason` in app/src/lib/computers/control.ts.
 */
function reasonOf(
  control: ComputerControl,
  request: ComputerControlRequest,
): string | undefined {
  if (request.source === "manual") return undefined;
  const reason = (control.reason ?? request.reason)?.trim() || undefined;
  if (!request.passkey || request.source === "passkey") return reason;
  return reason ? `${reason} ${PASSKEY_NOTICE}` : PASSKEY_NOTICE;
}

/** The step a request names, by the call's id or the message its answer came in. */
function namedStep(
  steps: readonly WaitStep[],
  toolCallId: string | undefined,
): WaitStep | undefined {
  if (!toolCallId) return undefined;
  return steps.find(
    (step) => step.id === toolCallId || step.alsoIds?.includes(toolCallId),
  );
}

/** The conversation's last computer step, when it has no answer yet. */
function lastComputerStepWaiting(
  steps: readonly WaitStep[],
): WaitStep | undefined {
  const last = steps.findLast((step) => isComputerStep(step.name));
  return last && !last.answered ? last : undefined;
}

/**
 * What this conversation draws for one Bot's computer, or null when nothing of it belongs here. `steps` are the
 * conversation's steps, oldest first. `guess` lets an open request that names no step here belong to the conversation's
 * last computer step: true only where the steps are this one Bot's (a conversation with one Bot).
 */
export function browserWaitOf(
  botId: string,
  steps: readonly WaitStep[],
  control: ComputerControl | null | undefined,
  guess: boolean,
): BrowserWait | null {
  if (!control) return null;
  const holding = control.holder === "human";
  const request = control.request;
  if (request) {
    const named = namedStep(steps, request.toolCallId);
    if (requestOpen(request)) {
      if (named || (guess && request.source !== "manual")) {
        const step = named ?? (guess ? lastComputerStepWaiting(steps) : null);
        if (step) {
          const reason = reasonOf(control, request);
          return {
            state: "open",
            botId,
            toolCallId: step.id,
            requestId: request.id,
            holding,
            ...(reason ? { reason } : {}),
          };
        }
      }
    } else if (named) {
      const ended = endedAs(request.status);
      if (ended) {
        const reason = reasonOf(control, request);
        return {
          state: "ended",
          botId,
          toolCallId: named.id,
          ended,
          ...(reason ? { reason } : {}),
        };
      }
    }
  }
  // A value the Bot asked for, which no request carries: the Bot's last computer step here is that ask, unanswered.
  const wanted = control.secretWanted?.trim();
  if (guess && control.secretId && wanted) {
    const step = lastComputerStepWaiting(steps);
    if (step?.name === SECRET_STEP)
      return {
        state: "open",
        botId,
        toolCallId: step.id,
        reason: wanted,
        holding,
      };
  }
  return null;
}
