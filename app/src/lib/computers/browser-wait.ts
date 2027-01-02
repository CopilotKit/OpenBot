import type {
  ComputerControlState,
  HandoffRequest,
} from "@openbot/shared/computer-control";
import { isWaitingForPerson } from "@/lib/copilot/approval-context";

/**
 * WHICH STEP OF A CONVERSATION THE BOT'S BROWSER IS WAITING ON THE PERSON FOR.
 *
 * A Bot's computer asks for a person in two ways. The Bot asks (`computer_request_help`), and that
 * call draws its own card. Or a step meets a page that needs a person: a Cloudflare check, a visible
 * challenge or a passkey on opening, reading or clicking through a page, or a person already at the
 * wheel when a step comes. Then the computer raises the request on the step itself, and the step is
 * a browser step, which the conversation folds into the turn's "Worked through 2 steps" line. Found
 * in dogfooding: the request had no card in the conversation at all, only the Computer said "The Bot
 * needs you", and on a phone, where the Computer is shut, the person saw a turn that looked over.
 *
 * So the conversation draws the request as a card under the step it stopped, read from the one
 * control state every view of the computer shares (`useComputerControl`): the Computer and the card
 * show the same request, and answering either answers both. It stays while the computer says the
 * request is open, through the rest of the stream and a reload, because it is read from the computer
 * and not from the stream.
 *
 * The step is the one the request names (`toolCallId`), where the conversation holds it. A request
 * that names no step here (a click that followed a link, or a step the server ran without saying
 * which) belongs to the conversation's last computer step, while that step has no answer yet.
 */

/** The steps the Bot asks with itself, each of which draws its own card. */
const ASKS_ITSELF: ReadonlySet<string> = new Set([
  "computer_request_help",
  "computer_request_secret",
  "computer_request_sign_in",
]);

/**
 * What the card says when the Bot's step came while the person held the wheel themselves: the step
 * waits, and runs once they hand back (`browserWaitStep`).
 */
export const WAITS_FOR_HAND_BACK =
  "Waiting for you to hand back the computer, then it carries on.";

/** A request still waiting on the person: not answered yet, or answered by taking the wheel. */
export function requestOpen(request: HandoffRequest | undefined): boolean {
  return request?.status === "waiting" || request?.status === "taken";
}

/**
 * Whether the conversation's computer card is only a line pointing at the side panel, open on this Bot's computer. A
 * request still waiting for the person is, since the panel answers it. Never once they hold the wheel: the Bot waits
 * on them then, and the conversation says so, with Hand back (ChatGPT's agent says so in the chat too,
 * help.openai.com/en/articles/11752874). FOUND ON STAGING (1 Jan 2027): it read only "You have control".
 */
export function pointsAtPanel(inPanel: boolean, holding: boolean): boolean {
  return inPanel && !holding;
}

/**
 * The computer's card for a job waiting on the person, where the main chat shows the job: the open request's own
 * words (the app's, for a person's own take), and the step it names. Null while no request is open.
 */
export function jobComputerWait(
  request: HandoffRequest | undefined,
): { reason: string | undefined; toolCallId: string | undefined } | null {
  if (!request || !requestOpen(request)) return null;
  return {
    reason: request.source === "manual" ? WAITS_FOR_HAND_BACK : request.reason,
    toolCallId: request.toolCallId,
  };
}

/**
 * The id of the open request a surface drawn for `toolCallId` may answer, or nothing when the request open now is
 * another step's (or none is open). Every button on that surface sends this id, so a card left over from an earlier
 * request can never cancel, take or hand back the current one.
 */
export function currentRequestId(
  request: HandoffRequest | undefined,
  toolCallId: string | undefined,
): string | undefined {
  if (!request || !requestOpen(request)) return undefined;
  if (toolCallId && request.toolCallId && request.toolCallId !== toolCallId)
    return undefined;
  return request.id;
}

/** A step as the conversation holds it: its call's id and name, and its answer once it has one. */
export type HeldStep = { id: string; name: string; result: string | undefined };

/** Whether a step has no answer yet: none at all, or only the stand-in of a step held for the person. */
export function unanswered(result: string | undefined): boolean {
  if (result === undefined) return true;
  try {
    return isWaitingForPerson(JSON.parse(result));
  } catch {
    return false;
  }
}

/**
 * The step the computer's request belongs to, and whether the request named it, or nothing when the
 * request is not this conversation's to show.
 */
export function browserWaitStep(
  steps: readonly HeldStep[],
  control: ComputerControlState | null,
): { toolCallId: string; named: boolean } | null {
  const request = control?.request;
  if (!request) return null;
  const named = request.toolCallId
    ? steps.find((step) => step.id === request.toolCallId)
    : undefined;
  if (named)
    return ASKS_ITSELF.has(named.name)
      ? null
      : { toolCallId: named.id, named: true };
  /*
   * Only an open request is drawn on a guess. A person's own take is theirs, not the Bot asking,
   * except while they hold the wheel and the Bot's last step has no answer: the computer turned that
   * step away because they had it, and the server holds it until they hand back, then runs it. The
   * card says so, rather than the step reading as stopped while the Bot waits for them.
   */
  if (!requestOpen(request)) return null;
  if (request.source === "manual" && request.status !== "taken") return null;
  const last = steps.findLast((step) => step.name.startsWith("computer_"));
  if (!last || ASKS_ITSELF.has(last.name) || !unanswered(last.result))
    return null;
  return { toolCallId: last.id, named: false };
}
