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
