import { createContext, useContext } from "react";
import { CUT_OFF_SENTENCE } from "@/lib/plugins/tool-result";

/**
 * WHAT A CUT-OFF STEP SAYS HAPPENED TO IT: the step says what happened to it.
 *
 * A step that was under way when its run was cut off has no result of its own (`cutOffStep`). Cut
 * off by nobody's choice (the server restarted, the run crashed), it reads "interrupted", and its
 * Bot carried on. Cut off by the person's own Stop, it reads "Stopped", the same word as the job it
 * belonged to, and nothing carried on. Derived on read, from the job's state (`stoppedByYou`), never
 * stored on the step.
 */
export type CutOffWord = "interrupted" | "stopped";

/**
 * The person stopped the job this conversation's work belongs to. Set by the conversation's screen
 * from the job's state; read by each row of steps (`ToolRow`), which applies it to its own steps
 * only when they are in the conversation's latest turn, the one the Stop cut off.
 */
export const JobStoppedByYou = createContext(false);

/** The word for a step cut off in the row being drawn. */
export const CutOffWordContext = createContext<CutOffWord>("interrupted");

export function useCutOffWord(): CutOffWord {
  return useContext(CutOffWordContext);
}

/** What a step the person's Stop cut off says, opened. */
export const STOPPED_STEP_SENTENCE =
  "You stopped the work before this step's result came back.";

/** What a cut-off step says, opened, for the way it was cut off. */
export function cutOffSentence(word: CutOffWord): string {
  return word === "stopped" ? STOPPED_STEP_SENTENCE : CUT_OFF_SENTENCE;
}
