/**
 * WHETHER A PROGRESS UPDATE IS SHOWN. A Claude model's progress update ("a note on what the model just
 * found and what it's about to do next, written for the person watching the agent") reaches OpenBot as
 * a summary written by another model (platform.claude.com, Thinking, "Progress updates between tool
 * calls" and "Summarized thinking": "Summarization is processed by a different model", read 16 Dec
 * 2026). Now and then that model writes about what it was handed, or declines, instead of
 * summarizing. Such a line is dropped, never shown: every engine reads the one rule
 * (progress-update-rule.json), tested against real lines (fixtures/progress-updates-real.json). The
 * Python engines read it through progress_update.py.
 *
 * Shown or not, an update is never the Bot's answer: every engine sends it on AG-UI's reasoning
 * channel, and the apps draw it as a status line in the turn's fold.
 */
import rule from "./progress-update-rule.json";

const DROPPED = rule.drop.map(({ pattern }) => new RegExp(pattern, "i"));

/** Whether a progress update's text is a line for the person: not empty, and not about its own input. */
export function isProgressLine(text: string): boolean {
  const line = text.trim();
  return line !== "" && !DROPPED.some((pattern) => pattern.test(line));
}

/**
 * WORDS A MODEL MARKS AS ABOUT ITS WORK ARE A PROGRESS UPDATE TOO, NEVER ITS ANSWER. OpenAI's
 * Responses API marks each assistant message with a `phase`: "commentary for intermediate assistant
 * updates, such as preambles before tool calls", "final_answer for the completed answer"
 * (developers.openai.com/api/docs/guides/reasoning, "phase parameter", read 1 Jan 2027), and OpenAI's
 * prompting guide for GPT-6.3 Astra calls a progress update "a brief commentary update" for
 * applications that display them (developers.openai.com/api/docs/guides/prompt-guidance, "Progress
 * updates"). Codex folds its commentary once the final answer shows, and reads a message with no
 * phase as the answer.
 *
 * FOUND IN REAL USE (GPT-6.3 Astra on the LangGraph engine): a GPT Bot's reply opened "The pricing
 * thread changed course: the team skipped the proposed A/B test. I'll separate decisions like that
 * from updates that don't identify who approved them." before its answer, a line about its own work
 * that its rules ask for while it works; Claude's same lines come as progress updates and went to the
 * turn's fold. So a message marked as commentary is a progress update on every engine, sent on AG-UI's
 * reasoning channel like Claude's; a message with no mark keeps its words in view, as before. The one
 * exception, as Codex advises (never fail a turn for want of a final answer): a step that ends the
 * turn with commentary and nothing else says it as its words, so no turn ends silent.
 */
export const WORKING_PHASE = "commentary";

/** Whether a message's `phase` marks its words as a line about the work rather than the answer. */
export function isWorkingPhase(phase: unknown): boolean {
  return phase === WORKING_PHASE;
}
