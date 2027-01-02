import {
  DECLINED_BY_PERSON,
  HANDLED_BY_PERSON,
  notCarriedOutReason,
  outcomeForPerson,
  SKIPPED_FOR_PERSON,
  skippedForPerson,
} from "@openbot/shared/approval-outcomes";
import type { ApprovalRequest } from "@/lib/approvals";
import { asText, flaggedFailure } from "@/lib/plugins/tool-result";

/**
 * A STEP SKIPPED FOR THE PERSON, AS IT STANDS NOW.
 *
 * A run nobody watches (a job, a routine, a goal) that reaches a step needing the person's yes skips
 * it and goes on: the server answers the call with `SKIPPED_FOR_PERSON`, a sentence for the model,
 * and the request waits under Needs you. That answer never changes, so a card that read only it said
 * the step was refused, in the model's words, for good: "Not changed" after the person allowed it and
 * the change was made (staging, 2 Jan 2027).
 *
 * What came of it lives on the approval the step asked, which the app already reads for the call
 * (`useApprovalOfCall`) and reads again when the server says approvals changed. So a skipped step is
 * drawn from that record: waiting, then running once allowed, then done, or not done with why. The
 * AI SDK keeps a tool part's approval the same way, from `approval-requested` through
 * `approval-responded` to `output-available`, `output-denied` or `output-error`
 * (ai-sdk.dev/docs/agents/tool-approvals, read 2 Jan 2027).
 */

/** Where a skipped step stands: waiting on the person, carried out, or ended one way or another. */
export type SkippedStepState =
  | "waiting"
  | "running"
  | "done"
  | "refused"
  | "failed"
  | "stopped";

export type SkippedStep = {
  state: SkippedStepState;
  /** What the person reads about it, in their words; none where the state says it all. */
  reason?: string;
};

/** The person's sentence for a step that waits for them. */
export const SKIPPED_STEP_WORDS = outcomeForPerson(SKIPPED_FOR_PERSON);

/**
 * Whether a call's answer says it was skipped for the person: as the server wrote it, or wrapped as
 * an error the way a Bot's harness may wrap it, with or without a paragraph for the Bot after it.
 */
export function skippedStep(result: unknown): boolean {
  if (result === undefined || result === null) return false;
  const text = asText(result);
  const answer = (flaggedFailure(text) ?? text).replace(/^Error: /, "");
  const [first = ""] = answer.trim().split(/\n\s*\n/);
  return skippedForPerson(first);
}

/** The approval as far as these read it: how it was answered, and what came of it. */
type Decided = Pick<ApprovalRequest, "status" | "decision" | "left"> & {
  result?: { error?: string } | null;
};

/**
 * Where a skipped step stands, from the approval it asked: waiting while nobody answered it (or while
 * it is unknown here), running once allowed, then done, declined, or not done with the reason.
 */
export function skippedStepNow(approval: Decided | undefined): SkippedStep {
  if (!approval || approval.status === "pending")
    return { state: "waiting", reason: SKIPPED_STEP_WORDS };
  if (approval.decision === "deny")
    return { state: "refused", reason: outcomeForPerson(DECLINED_BY_PERSON) };
  if (approval.decision === "handled")
    return { state: "done", reason: outcomeForPerson(HANDLED_BY_PERSON) };
  // The conversation could not be carried on after it: the approval's own line says what came of it.
  if (approval.left) return { state: approval.left.done ? "done" : "failed" };
  const error = approval.result?.error;
  // Ended with no answer from anyone: withdrawn, or its conversation went on.
  if (!approval.decision)
    return error
      ? { state: "stopped", reason: outcomeForPerson(error) }
      : { state: "stopped" };
  if (error !== undefined) {
    const broke = notCarriedOutReason(error);
    return { state: "failed", reason: broke || outcomeForPerson(error) };
  }
  if (approval.result || approval.status === "completed")
    return { state: "done" };
  return { state: "running" };
}
