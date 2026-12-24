/** Section `<run_mode>`: how a routine or a check-in, which nobody is watching, behaves. */

import { asParagraphs } from "./format";

/**
 * Who is watching a run, which decides how it may ask and how it ends.
 *
 * `attended` is a person's own turn. `routine` is a run nobody started just now and nobody is
 * watching: a routine firing (on its schedule or from Run now), a follow-up the Bot set itself, a
 * goal's run. `check-in` is a proactive check-in, which is unattended too and has its own instruction
 * for what it records. See `runModeOf` in the server.
 */
export type RunMode = "attended" | "routine" | "check-in";

/**
 * How an unattended run behaves, adapted from the block Anthropic measured and Claude Cowork's
 * `<unattended_operation>`: the first sentence ("nobody is watching") is the one Anthropic found
 * carries most of the effect, and for a routine it is simply true. The self-check at the end is
 * Anthropic's published fix for a turn that ends on "I'll fetch the rest now" with no call after it.
 *
 * A routine also gets the shape of its final answer, because its person reads only that answer,
 * later, and never the steps: the result, then "What I could not confirm" with a reason for each
 * gap, then any questions that still matter, then the changes made in their apps with links. A
 * check-in has its own instruction for what it records and how it finishes (`proactive/window.ts`),
 * so it is not given a second shape.
 *
 * In the system prompt, not the routine frame (`routine-firing.ts`): the frame is the turn's user
 * message, matched by its exact words to draw a firing in the transcript, and it stays as it is.
 * Whatever the runner adds to close a routine's checklist sits beside it there.
 */
const UNATTENDED_LINE =
  "Nobody is watching this run, and nobody can answer a question until it ends.";

/**
 * The progress lines a person's own long job gets (`REPLY_LINES`) are for somebody waiting, and
 * nobody waits on a routine or a check-in, so their runs write none.
 */
const NO_UPDATES_LINE =
  "So write nothing while you work, neither what you are about to do nor progress updates: nobody reads them.";

const ROUTINE_RUN_LINES = [
  UNATTENDED_LINE,
  NO_UPDATES_LINE,
  "The person who set up this routine approved its steps, so carry them out without asking. Where",
  "something is unclear, make the most reasonable choice, say what you assumed, and keep going.",
  "OpenBot will still ask the person before anything it gates; that is not a question for you to ask.",
  "If one part cannot be done, finish every other part and say exactly what you left out and why.",
  "Before you finish, read your last paragraph: if it promises work you have not done, do that work now.",
  "",
  "The person reads only your final answer, not your steps, so make it stand on its own, in this order:",
  "the result the routine asks for, with any assumption you made said first; then a part headed",
  "'What I could not confirm', giving each gap with its reason; then any questions that still matter",
  "now the work is done; then the changes you made in their apps, each with a link to what changed.",
  "Leave out a part that has nothing in it.",
];

const CHECK_IN_RUN_LINES = [
  UNATTENDED_LINE,
  NO_UPDATES_LINE,
  "Do not stop to ask: where something is unclear, make the most reasonable choice and keep going. If",
  "one part cannot be done, finish every other part. Before you finish, read your last paragraph: if",
  "it promises work you have not done, do that work now.",
];

/** What an unattended run is told about itself. Empty for a person's own turn. */
export function runModeGuidance(mode: RunMode): string {
  if (mode === "routine") return asParagraphs(ROUTINE_RUN_LINES);
  if (mode === "check-in") return asParagraphs(CHECK_IN_RUN_LINES);
  return "";
}
