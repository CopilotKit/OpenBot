/**
 * Written by scripts/generate-mobile-shared.ts from shared/approval-outcomes.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * What a Bot is told when a step it asked for was not carried out by it, and what the person sees
 * for the same step.
 *
 * The sentences below are written to the model: they say who decided, and what to do next, so the
 * Bot reports it truthfully and does not go looking for another way round. The same text came back
 * as the step's result and was drawn as it stood, in the transcript beside "Ran a command" and in
 * the Computer panel's Activity, so a person read "Do not try this action ... again" about their own
 * decision. They live here, beside {@link outcomeForPerson}, so the app can translate exactly the
 * sentences the server sends, and a change to one cannot leave the other behind.
 *
 * EVERY SENTENCE THE SERVER ANSWERS A STEP WITH IS EXPORTED FROM HERE, the fixed ones as constants
 * and the ones that carry a reason as functions. The server's own test
 * walks these exports and the approval service's, and fails on any that a person would still read in
 * the words written for the Bot, so a sentence added later cannot leak by being forgotten here.
 */

import { afterRefusedSend, isAfterRefusedSend } from "./bot-prompt/unsent";

/**
 * What the Bot is told when the person says no. Plain, and distinct from a policy or boundary
 * refusal, so the model reports it truthfully and does not go looking for another way round it.
 *
 * A NO TO ONE STEP IS NOT A STOP TO THE TASK. Only the person's Stop ends the turn; their Deny on a
 * card answers that one call. Claude Code answers a refused call the same way: carry on with the
 * other tasks that don't depend on it, use other ordinary tools, but never a way around the refusal
 * (code.claude.com/docs/en/permission-modes, read 14 Dec 2026; a background subagent's denied call
 * "without stopping the subagent", code.claude.com/docs/en/sub-agents). Before, the Bot was told only
 * not to try again, and a long task often ended at the first card the person turned down.
 */
export const DECLINED_BY_PERSON =
  "The person declined this action when you asked for their approval, so it was not done. This was their decision, not a policy or a boundary. Do not try this action, or anything that gets the same result another way, again in this conversation unless the person asks you to in words. If you have other work in this task that doesn't depend on it, carry on with that; in your answer, say you did not do this because they declined.";
/**
 * What a Bot was told for a declined step before the sentence above, kept so a conversation that
 * holds it is still said to the person as their own decision.
 */
export const DECLINED_BY_PERSON_BEFORE =
  "The person declined this action when you asked for their approval, so it was not done. This was their decision, not a policy or a boundary. Do not try this action, or anything equivalent, again in this conversation unless the person asks you to in words; tell them you did not do it because they declined.";
/**
 * WHAT A BOT IS TOLD AFTER ANY OTHER REFUSAL OF A STEP (a rule, an admin's setting, a boundary),
 * as a paragraph of its own after the refusal's reason: the reason is the person's to read, this is
 * for the Bot only, and {@link outcomeForPerson} leaves it out. Claude Code's refusal says the same:
 * carry on with tasks that don't depend on it, ordinary tools are fine, no workaround
 * (code.claude.com/docs/en/permission-modes, read 14 Dec 2026).
 */
export const CARRY_ON_AFTER_REFUSAL =
  "If you have other work in this task that doesn't depend on this step, carry on with it. Other ordinary tools are fine, but don't look for a way around this refusal; if the step is essential, say so in your answer.";
/**
 * A refusal's reason with {@link CARRY_ON_AFTER_REFUSAL} after it, once. For a refused send, post or
 * share, pass the draft tools the Bot holds on that app: what it does next ({@link afterRefusedSend},
 * a draft first where it can save one) goes between them, for the Bot only as well.
 */
export function withCarryOn(
  reason: string,
  unsent?: { draftTools: readonly string[] },
): string {
  const said = reason.trimEnd();
  if (said.endsWith(CARRY_ON_AFTER_REFUSAL)) return said;
  return unsent
    ? `${said}\n\n${afterRefusedSend(unsent.draftTools)}\n\n${CARRY_ON_AFTER_REFUSAL}`
    : `${said}\n\n${CARRY_ON_AFTER_REFUSAL}`;
}
/**
 * A refusal as the person reads it: without the paragraphs after it that were for the Bot
 * ({@link CARRY_ON_AFTER_REFUSAL}, {@link ASK_AFTER_REFUSALS}, a refused send's next step), in
 * whichever order they came.
 */
function withoutBotParagraphs(text: string): string {
  let said = text.trimEnd();
  for (let found = true; found; ) {
    found = false;
    for (const paragraph of [CARRY_ON_AFTER_REFUSAL, ASK_AFTER_REFUSALS]) {
      if (said.endsWith(paragraph) && said.length > paragraph.length) {
        said = said.slice(0, -paragraph.length).trimEnd();
        found = true;
      }
    }
    const cut = said.lastIndexOf("\n\n");
    if (cut > 0 && isAfterRefusedSend(said.slice(cut + 2))) {
      said = said.slice(0, cut).trimEnd();
      found = true;
    }
  }
  return said.length === text.trimEnd().length ? text : said;
}
/**
 * A STEP NOBODY WAS THERE TO APPROVE, IN A RUN NOBODY WATCHES (a routine, a goal, a check-in, a
 * task). The step is skipped and the run finishes everything else; the request waits under Needs you,
 * and is carried out when the person allows it. Claude's scheduled tasks do the same and report
 * "Scheduled task skipped a step" (claude.com/docs/third-party/claude-desktop/scheduled-tasks, read
 * 14 Dec 2026); Claude Code's unattended runs deny what would prompt and carry on
 * (claude.com/changelog/claude-code-deny-instead-of-prompting, 6 Nov 2026).
 */
export const SKIPPED_FOR_PERSON =
  "Skipped: this step needs the person's approval and nobody is here to give it now, so it was not done yet. It waits for them under Needs you and is carried out once they allow it. Don't try it another way. Carry on with everything that doesn't depend on it, and in your final answer say which step you skipped and that it waits for their approval.";
/**
 * Several refusals in a row on a run a person watches: the Bot stops trying and asks them. Claude
 * Code's auto mode goes back to asking the person after 3 refusals in a row or 20 in all
 * (code.claude.com/docs/en/permission-modes, read 14 Dec 2026). A paragraph after the refusal, for
 * the Bot only, as {@link CARRY_ON_AFTER_REFUSAL} is, and left out for the person the same way.
 */
export const ASK_AFTER_REFUSALS =
  "Several of your steps have now been refused or declined. Stop trying other ways to get this done: ask the person how they want to go on.";
/**
 * Too many refusals on a run nobody watches: OpenBot runs none of its remaining steps, and the Bot
 * writes its report. Claude Code's unattended run ends after its refusal limit
 * (code.claude.com/docs/en/permission-modes, read 14 Dec 2026).
 */
export const STOPPED_AFTER_REFUSALS =
  "Not run: OpenBot stopped this task's steps because too many of them were refused or skipped. Write your final answer now: what you did, and which steps were refused or skipped.";
/** What a Bot retrying an action that is still waiting is told, instead of opening a second request. */
export const ALREADY_WAITING =
  "An identical request is already waiting for the person's decision on the Bot's page in OpenBot, so this was not done and no second request was made. Do not repeat it; wait for their answer.";
/**
 * ONE VOICE FOR EVERY STEP THAT DID NOT RUN: what happened, then the same two ways on.
 *
 * Three of these used to point three ways: "Do not assume it succeeded", "Run it again if it is
 * still needed" and "Continue without it". A Bot told only not to assume did nothing with the gap,
 * and one told to carry on left it out of its answer without a word. Every "not run" answer now says
 * what happened and then the same thing: run it again if it is still needed, or say in the answer
 * that it could not be had. `why` is one sentence, with its full stop.
 */
export function notRun(why: string): string {
  return `Not run: ${why} Run it again if you still need it, or say in your answer that you could not get it.`;
}

export const WITHDRAWN_APPROVALS_OFF = notRun(
  "this request was withdrawn because the person switched off asking before changes.",
);
export const WITHDRAWN_RULE_ALLOWS = notRun(
  "this request was withdrawn because a rule the person saved now allows it without asking.",
);
/**
 * What a hand-off answers the Bot with once the person has done it themselves.
 *
 * Not a refusal, and the one sentence here that is not "not done": the thing was done, by the
 * person. See {@link doneByPerson}.
 */
export const HANDLED_BY_PERSON =
  "The person did this themselves. Do not repeat it; continue from what they have done.";
/**
 * An approved step that started, on a process that stopped before saving what happened. Repeating it
 * could do it twice, so it is not repeated, and the Bot is told to find out.
 */
export const OUTCOME_UNKNOWN =
  "This action was started but its outcome is unknown. It was not repeated. Check whether it happened before asking the person again.";
/** An approved step that was turned away by the check just before it ran, with no reason of its own. */
export const NOT_DONE = "Not done.";
/**
 * A step asked for in the same breath as one that waited for the person, which the turn stopped
 * before running. The turn picks up again with an answer for every step it asked for, so a Bot that
 * waits for all of them before it goes on (the Claude Agent SDK's does) is not left waiting for ever.
 */
export const NOT_RUN_WHILE_WAITING = notRun(
  "the turn stopped before this step to wait for the person on another step asked for at the same time.",
);

/**
 * A computer action asked for in the same step as one that failed before it, which was not run. The
 * page is no longer the one the Bot planned the rest of the step on, so it looks again first. See
 * `shared/tool-steps.ts`.
 */
export const NOT_RUN_AFTER_FAILURE =
  "Not run: an earlier browser action in this step failed. Look at the page again before trying it.";

/**
 * A call nothing answered before the conversation went on: the browser never took the step (its page
 * was not listening when the run ended), or the turn moved on without it. Nothing turned it away, so
 * a person reads it as a step that didn't run, never as one that was blocked.
 */
export const NOT_RUN_UNANSWERED = notRun(
  "no result came back for this call before the conversation moved on.",
);

/**
 * An approved step that the check just before it ran turned away. `why` is one sentence, with its
 * full stop, written for whoever reads it ("The rule that allowed this was removed before it ran.").
 */
export function notDoneOnRecheck(why: string): string {
  return `Not done: ${why} Ask the person again if it is still needed.`;
}

/** An approved step whose work ran out of tries, with what stopped it. */
export function notCarriedOut(reason: string): string {
  return `${NOT_CARRIED_OUT_OPENING}${reason.slice(0, 300)}${NOT_CARRIED_OUT_CLOSING}`;
}

const NOT_CARRIED_OUT_OPENING =
  "Not done: this action could not be carried out (";
const NOT_CARRIED_OUT_CLOSING =
  "). Check whether it happened before asking the person again.";

/**
 * What stopped an approved step, read back out of {@link notCarriedOut}'s sentence, or undefined
 * when the text isn't one. Beside the sentence, so a reader of it can't drift from its wording: it
 * broke, which a card says as a failure with its reason, not as a step that didn't run.
 */
export function notCarriedOutReason(text: string): string | undefined {
  const said = text.trim();
  if (
    !said.startsWith(NOT_CARRIED_OUT_OPENING) ||
    !said.endsWith(NOT_CARRIED_OUT_CLOSING)
  )
    return undefined;
  return said
    .slice(NOT_CARRIED_OUT_OPENING.length, -NOT_CARRIED_OUT_CLOSING.length)
    .trim();
}

const FOR_PERSON = new Map<string, string>([
  [DECLINED_BY_PERSON, "You declined it."],
  [DECLINED_BY_PERSON_BEFORE, "You declined it."],
  [SKIPPED_FOR_PERSON, "Skipped. It waits for your approval under Needs you."],
  [
    STOPPED_AFTER_REFUSALS,
    "Not done. The Bot stopped after too many of its steps were refused or skipped.",
  ],
  // Only ever sent after a refusal, which is what the person reads; on its own, it says what happened.
  [
    ASK_AFTER_REFUSALS,
    "Not done. Several of the Bot's steps were refused, so it checks with you.",
  ],
  [CARRY_ON_AFTER_REFUSAL, "Not done. It was refused."],
  [ALREADY_WAITING, "It's already waiting for your answer."],
  [WITHDRAWN_APPROVALS_OFF, "Withdrawn. You turned off asking before changes."],
  [WITHDRAWN_RULE_ALLOWS, "Withdrawn. A rule you saved now allows it."],
  [HANDLED_BY_PERSON, "You did it yourself."],
  [
    NOT_RUN_WHILE_WAITING,
    "Not done. The Bot stopped to wait for you on another step.",
  ],
  [NOT_RUN_AFTER_FAILURE, "Not done. A step before it didn't work."],
  [NOT_RUN_UNANSWERED, "Not done. It didn't run before the Bot went on."],
  [
    OUTCOME_UNKNOWN,
    "It started, but OpenBot can't tell whether it finished. It wasn't run again.",
  ],
]);

/**
 * The sentence a person reads for a step the Bot did not carry out. A known sentence is replaced
 * whole. Any other "Not done: <why>." or "Not run: <why>." keeps its first sentence and loses what follows it, which is
 * the Bot's next step ("Ask the person again if it is still needed."). Anything else is a boundary
 * or the computer speaking, already written for a person, and is returned as it is.
 */
export function outcomeForPerson(given: string): string {
  // The paragraphs after a refusal that were for the Bot are never the person's to read.
  const text = withoutBotParagraphs(given);
  const known = FOR_PERSON.get(text.trim());
  if (known) return known;
  // A step whose run was cut off before it answered, in the words the server tells the Bot that with.
  if (text.trim().startsWith("Outcome unknown:"))
    return FOR_PERSON.get(OUTCOME_UNKNOWN) ?? text;
  if (!text.startsWith("Not done:") && !text.startsWith("Not run:"))
    return text;
  const end = firstSentenceEnd(text);
  return end === -1 ? text : text.slice(0, end + 1);
}

/**
 * Whether a step's answer says the person did it themselves. That step was done, by them, and is
 * drawn as done, not as refused: nothing was turned away.
 */
export function doneByPerson(text: string): boolean {
  return text.trim() === HANDLED_BY_PERSON;
}

/**
 * Whether a step's answer says the person declined it. Refused like a boundary's no, but the
 * person's own decision, so it is said as theirs.
 */
export function declinedByPerson(text: string): boolean {
  const said = withoutBotParagraphs(text).trim();
  return said === DECLINED_BY_PERSON || said === DECLINED_BY_PERSON_BEFORE;
}

/**
 * Whether a step's answer says it was skipped because nobody was there to approve it: not refused,
 * waiting for the person under Needs you. See {@link SKIPPED_FOR_PERSON}.
 */
export function skippedForPerson(text: string): boolean {
  return withoutBotParagraphs(text).trim() === SKIPPED_FOR_PERSON;
}

/** Where the first sentence ends: a full stop followed by a space, outside any parentheses. */
function firstSentenceEnd(text: string): number {
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "(") depth += 1;
    else if (character === ")") depth = Math.max(0, depth - 1);
    else if (character === "." && depth === 0 && text[index + 1] === " ")
      return index;
  }
  return -1;
}
