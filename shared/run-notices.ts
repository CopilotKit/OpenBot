/**
 * What the run harness says to the model when a run is about to end unfinished.
 *
 * Every sentence the harness itself puts in front of the model lives here and nowhere else, so the
 * wording can be changed in one place without touching the mechanism that decides when to send it.
 * Each one is sent as a one-turn message: it is added to what the Bot is sent for the run it is for
 * and never written to the conversation, so the person never sees it and the next turn never
 * inherits it. A send-back reaches every Bot the same way, whatever engine it runs on and wherever it
 * is hosted: as a user message on its next AG-UI run.
 */

/**
 * Sent with a run's last step, which goes to the model with its tools switched off.
 *
 * Before this the step was silent: the model was handed no tools and no reason, and a routine
 * twenty lookups deep ended "I'll fetch the rest now" on a step where it could fetch nothing.
 */
export const LAST_STEP_NOTICE =
  "This is the last step of this run, so your tools are now off. Answer now from what you already have: give the result first, then say what you did not get to and why.";

/**
 * Sent when a turn ended in words alone with the work it was given not done: it handed a step back
 * to the person that the Bot could take with its own tools, it announced a step and made no call to
 * take it, it asked something it could settle itself, or, with nobody watching, it left part of the
 * job undone and named nothing blocking it. `left` is what a separate check of the turn found still
 * owed, said to the Bot in a sentence or two.
 *
 * It never sends the Bot to ask the person: a send-back that ended in a question the Bot could
 * settle would trade one stop for another.
 *
 * The shape of Anthropic's own continuation for an agent that ends a turn with work open ("Your task
 * list still has open items: ... Continue with them. If one is blocked, say what is blocking it."),
 * and of Claude Code's Stop hook, which hands Claude the reason it may not stop yet. It ends on the
 * way out, so a turn that truly cannot go on says why rather than being sent back again.
 */
export function sendBackNotice(left: string): string {
  return `Your turn ended before the work you were given was done. ${left.trim()} Carry on with it now, with your own tools. Don't hand it back as a question: where a choice can be undone, make it and say what you assumed. If something truly blocks you, say what it is and what the person needs to do.`;
}

/** One part of a routine's checklist, by its number, as a nudge lists it. */
export type OpenPart = { number: number; text: string };

/** Sent when a routine's answer leaves parts of its checklist open, alone or after a promise. */
export function openPartsNudge(open: readonly OpenPart[]): string {
  const listed = open.map((part) => `${part.number}. ${part.text}`).join("; ");
  return `These parts of the routine are still open: ${listed}. Do them now, or close each one by its number as Done, Blocked (with the reason) or Skipped (with the reason).`;
}

/**
 * The checklist a multi-part routine's firing carries, added under the instruction for the model.
 * The parts are the instruction's own list items, numbered as the model is asked to close them.
 */
export function checklistNotice(parts: readonly string[]): string {
  return [
    `This routine has ${parts.length} parts. Before you finish, close every one by its number: Done, Blocked (with the reason) or Skipped (with the reason).`,
    ...parts.map((part, index) => `${index + 1}. ${part}`),
  ].join("\n");
}
