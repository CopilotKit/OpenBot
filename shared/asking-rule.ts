/**
 * What only the person can answer: one rule, read by every Bot and by every check that stands between
 * a Bot and its person.
 *
 * THREE PLACES SAID IT THREE WAYS. The Bot's standing instructions (`bot-prompt.ts`), the check that
 * reads a question before it goes (the server's `question-check.ts`) and the check that reads how a
 * turn ended (the server's `unfinished-ending.ts`) each wrote their own list of what is the person's
 * to answer. They drifted: the question check let a Bot "leave a marked gap" for any detail only the
 * person knows, a rule written for drafts, and read it onto a calendar event.
 *
 * FOUND ON STAGING (2026-12-05, Claude Opus 5.5 at High, build staging-20261205-79). Asked "Put my
 * dentist appointment on my calendar for next weekend", a Bot searched the calendar (nothing, with a
 * note that the list may run to more pages) and the mailbox (old dentist invites for other dates),
 * then asked "Which day and what time is the dentist appointment?". The question check answered
 * "settle": read the remaining pages, and if no time turns up "create the event with the time left as
 * a marked gap". The Bot was told nobody was asked and not to ask again, so it put an all-day
 * "Dentist appointment [time TBD]" on the calendar. Claude, on the same task, looked, asked once and
 * created the exact event.
 *
 * WHAT THE LEADERS DO. Anthropic's prompting guidance: "Never use placeholders or guess missing
 * parameters in tool calls", and for actions that "are hard to reverse, affect shared systems, or
 * could be destructive, ask the user before proceeding" (platform.claude.com/docs/en/build-with-claude/
 * prompt-engineering/claude-prompting-best-practices). claude.ai's Opus 5.5 system prompt "tries to
 * address even an ambiguous query before asking for clarification" (platform.claude.com/docs/en/
 * release-notes/system-prompts/claude-opus-5-5): it looks first, then asks what is left. So a question
 * only the person can answer is asked; a look already taken is not taken again in its place; and what
 * only they know is never stood in for in anything saved or sent. Only a draft for them to look over
 * carries it as a marked gap, as the grounding rule in `bot-prompt.ts` says.
 *
 * The cases name kinds of fact and kinds of step, never an app or a tool, so they hold for any app,
 * any engine and any connected Bot.
 *
 * A LARGE JOB THAT CONTRADICTS ITS OWN MATERIAL (parity round 4, from claude.ai's agentic prompt: "An
 * expensive request that disagrees with its own material is not clear yet; Claude asks before
 * building on it", and "If the person has said how they want this handled — ask first, or make the
 * call ... go with what they said"). Added to the large-work case, so a check lets that question go
 * and still holds back one about a single draft. Asking first is already the fourth case.
 */

/** The kinds of question only the person can answer. Every check lets each of them go to the person. */
export const ONLY_THE_PERSON_CAN_ANSWER: readonly string[] = [
  "a fact about the person, their plans or their wishes that a step needs to be right and that is in neither the request nor anything already read, such as the day and time of an appointment being put on their calendar, or how much they want to spend on what is being bought",
  "which of several existing things to change, or whom to send, post or share to, when the request does not tell them apart",
  "a confirmation before a step that is hard to undo or reaches other people, which they did not ask for",
  "anything they asked to be asked, or to confirm before the work goes on",
  "a choice between readings that lead to large pieces of work slow to redo (not a single draft, file or answer), or such a piece of work whose request contradicts its own material, unless the person said to make the call without asking",
];

/**
 * The clause a Bot acts on, said to it in its asking guidance (`bot-prompt.ts`). Short, because every
 * connected Bot is sent that section and its standing role has a byte budget; {@link NO_STAND_IN} is
 * the same rule in full, for the checks.
 */
export const NO_STAND_IN_CLAUSE =
  "never put a placeholder or a guess in its place in anything you save or send, such as an event marked 'time to be confirmed'";

/**
 * What only the person knows is never stood in for. Said to a check: "the person" is the one the Bot
 * works for.
 */
export const NO_STAND_IN =
  "What only the person knows is never stood in for by a placeholder or a guessed value in anything saved into their apps or sent: an event, a record, a row, a message, a setting. A calendar event marked 'time to be confirmed' is such a stand-in. Only something new that they will look over before anything goes out (a draft, a new document or file, an answer in the conversation) may carry it, as a marked gap for them to fill.";

/**
 * When an answer can still be found, and when the looking is done. Without it a check read a search
 * that found only other things, and a list's note that it may run to more pages, as "the Bot can find
 * this itself", and sent back a question only the person could answer.
 */
export const LOOKED_ALREADY =
  "An answer can still be found only when the request or what was read points to where it is: an item not yet opened that would say it. A search that came back empty, or with only items that do not answer it (other dates, other people, other things), is a look already taken, and a note that a list may run to more pages is no sign the answer is on them.";

/** The cases as one sentence's list, for a prompt that says them in a line. */
export function onlyThePersonCanAnswer(): string {
  return ONLY_THE_PERSON_CAN_ANSWER.join("; ");
}
