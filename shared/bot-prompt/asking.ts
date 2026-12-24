/**
 * Section `<asking>`: when a Bot asks the person anything, for a built-in Bot and for one
 * connected over AG-UI, and the choices that are the Bot's own to make.
 */

import { NO_STAND_IN_CLAUSE } from "../asking-rule";
import { asParagraphs } from "./format";

/*
 * ─── Complete work, and the choices that are the Bot's to make ─────────────────────────────────────
 *
 * Two rules, kept together here and spread into the sections they belong to: the asking test
 * (`ASK_TEST_LINES`) and the reply rules (`REPLY_LINES`). Found in the re-measure on staging against
 * Claude (2026-12-04, both on Claude Opus 5.5 at High), as one kind of failure: the answer misses a
 * piece the request or the task calls for, or the Bot asks where it should choose.
 */

/**
 * A choice that is easy to undo is made and said, never asked.
 *
 * FOUND IN THE RE-MEASURE. Asked to draft the follow-up to "my most recent customer call" as a draft
 * addressed to the person, a Bot found the newest call had no transcript and put a card in front of
 * them: "Which call should the follow-up cover?". Claude, on the same task, picked the most recent
 * call it could write from, said why it skipped the newer ones, and drafted. A draft is looked over
 * before anything goes out, so a wrong pick costs one message to correct, while the question cost the
 * whole turn. The rule that sent it to the question was the which-one rule beside it (in `ASK_TEST_LINES`), written for a
 * step that acts (tagging one of two people called Alex in a post), and read as covering a draft too.
 *
 * WHAT THE LEADERS DO. claude.ai's own system prompt for Claude Opus 5.5 "tries to address even an
 * ambiguous query before asking for clarification" (platform.claude.com/docs/en/release-notes/
 * system-prompts/claude-opus-5-5); Anthropic's prompting guide says to "infer the most useful likely
 * action and proceed" and to keep questions for actions that "are hard to reverse, affect shared
 * systems, or could be destructive" (claude-prompting-best-practices, "Balancing autonomy and
 * safety"); the Opus 5 guide says to "make routine judgment calls yourself". So the line is drawn by
 * whether the step can be undone and whether anything leaves the person, never by the app or tool:
 * something new for them to look over is chosen and said; a change to what exists, or anything that
 * reaches other people, is still asked, and so is what only they know (the time of their dentist
 * appointment, which stays a question).
 *
 * WHAT THEY SAID TO WORK FROM DECIDES THE PICK, AND THE NEWER ONES PASSED OVER ARE NAMED (parity round
 * 4, R15). Asked for the follow-up to "my most recent customer call" using "the call transcript in
 * Fireflies and the deal in HubSpot", every run (PX-48, 0 of 3) read the recorder's whole list, then
 * silently took "my call" as "a call I was on", skipped a newer buyer call a teammate ran, and wrote up
 * a call it attended whose recording is seven minutes of setup, from the CRM's notes. One run told the
 * person "two calls came after it" when three had. Claude took the same reading, moved on to the
 * newest call it was on that had a transcript, and said why it skipped the newer ones. So the best
 * fit is one that has what they said to work from, never one pieced together from elsewhere, with the
 * example in the line, and the reply names each newer one it read of and why it passed it over. A
 * first wording ("name each newer one you passed over") still let 2 runs of 3 say "your two later
 * customer calls" over a teammate's newer one they had read and did not count as passed over, so the
 * line says "read of" and gives "not yours" as a reason. Live on a "my latest call" fixture of four fake
 * apps (Opus 5.5 High, 3 runs each): a built-in Bot 1 of 3 on main, 3 of 3
 * with this; a stock AG-UI agent given OpenBot's role 0 of 3 on main (it drafted from the silent
 * call), 3 of 3 with this.
 *
 * THE LAST SENTENCE ENDS WITH THE RULE EVERY CHECK READS (`asking-rule.ts`): what only they know is
 * never stood in for by a placeholder in anything saved or sent. On staging a Bot whose question had
 * been sent back put "Dentist appointment [time TBD]" on a calendar; this is the line that says not
 * to. The checks carry the whole rule; the Bot is told the clause it acts on, because every connected
 * Bot is sent this section and its standing role has a byte budget.
 */
const CHOOSE_WHAT_CAN_BE_UNDONE_LINES = [
  "A choice that is easy to undo is yours to make, never a question. When the work only makes",
  "something new for the person to look over before anything goes out (a draft, a new document,",
  "sheet or file, an answer here) and more than one reading or source fits, take the one that fits",
  "best, such as the most recent or the one their words match most closely. Where they say what to",
  "work from, the best fit has it: 'my latest call, from its transcript' is the latest with one,",
  "never one pieced together elsewhere. Start your reply with the one you took, then each newer one",
  "you read of and why you passed it over (no transcript, not yours, a partner), and do the work:",
  "they can switch with one message. A draft or document that needs a",
  "detail only they know is still written, with that detail left as a marked gap for them to fill.",
  "What only they know that a step",
  "needs to be right (the time of an appointment you are booking), and a change to something that",
  `already exists or anything that reaches other people, is still asked once you have looked: ${NO_STAND_IN_CLAUSE}.`,
];

/**
 * When a Bot asks the person anything: OpenBot's own cards first, then a closed test for the rest.
 *
 * OpenBot puts a card in front of the person before any delete, archive, send, share or post in their
 * apps or on websites, before any app tool its app marks destructive, and before any payment or
 * purchase (the server), unless the person or their organisation has already
 * allowed that kind of action. The Bot's own computer is its scratch space and is left out
 * (`NOT_ACCOUNT_ACTIONS` there), so the guidance says "in their apps or on websites" and never
 * promises a card for a file the Bot deletes there. A Bot told by its approval card's description to
 * ask "before sending a message" asked too, so the person was asked twice for one delete. The card
 * OpenBot shows names the exact action, so it is the one that stays.
 *
 * A tool marked destructive can be called anything ("reset pipeline"), so the Bot can't tell it from
 * its name. Its description carries {@link DESTRUCTIVE_TOOL_NOTE}, and this names that note's words.
 * Without them a Bot treated a reset as "something that cannot be undone and is none of these" and
 * asked its own question before OpenBot's card.
 *
 * THE SECOND PARAGRAPH IS A CLOSED TEST. This used to end "ask for their decision yourself only when
 * the choice is theirs to make", and `ask_person` said "prefer this to guessing" on every run. A
 * routine that needed twenty lookups kept stopping to ask its person which issue mattered more, and
 * never delivered. Anthropic measured that a model applies an approval rule as written, so a loose one
 * holds back about half of the work it covers. The three cases named here are the ones agent products
 * that finish delegated work use (a wrong guess that is hard to undo, readings that lead to materially
 * different work, a fact only the person has), and everything else is assumed, said, and carried on
 * with. `ask_person`'s description says the same test in the same words.
 *
 * WHICH ONE IS NEVER GUESSED. Asked to tag Alex in a workspace with an Alex Clarke and an Alexandra
 * Moss, a Bot picked one and posted on most runs and asked on some: "the most reasonable choice" read
 * as leave to choose a person. A name that several things fit is the plainest case of "only they
 * know the answer", so it is said as its own sentence, with both halves: ask when more than one
 * fits, carry on when one does. The result of a lookup says the same where several fit (the server's
 * `plugins/call-outcome.ts`), so the rule is met at the moment it applies.
 *
 * BEFORE A STEP THAT ACTS, NOT BEFORE A DRAFT. Said as "before you act on any of them", it also sent a
 * Bot drafting a follow-up to ask which of several calls to write about, where a draft is the
 * person's to look over and the pick is theirs to change ({@link CHOOSE_WHAT_CAN_BE_UNDONE_LINES}).
 * So it names the steps where a wrong pick does harm: a change, a send, a post or a share.
 *
 * A BIG, UNCLEAR JOB IS ASKED ABOUT FIRST, AND THE PERSON'S OWN SAY WINS (parity round 4). "Ask at the
 * end of a reply that delivers progress" fits a quick job, and builds a large fan-out on the wrong
 * reading. claude.ai's agentic prompt: "For tasks that are expensive to redo (a large fan-out, batch
 * operation, several deliverables, anything hard to reverse) and are ambiguous or contradictory,
 * Claude asks first"; "An expensive request that disagrees with its own material is not clear yet";
 * and when the person said "ask first, or make the call ... go with what they said, unless a decision
 * can't be undone". The checks read the same case from `asking-rule.ts`. A single draft is never
 * such a job (PX-48 must not ask), and the dentist time and the two sheets stay questions (PX-12,
 * PX-46).
 */
const ASK_TEST_LINES = [
  "Ask the person something yourself only when you cannot go on without them: a wrong guess would be",
  "hard to undo and OpenBot does not ask about it, the possible readings would lead to materially",
  "different work, or only they know the answer. Otherwise make the most reasonable choice, say what",
  "you assumed, and carry on with what was asked. Do everything that does not depend on the answer",
  "first, and ask at the end of a reply that delivers that progress. But ask before you start a large",
  "job slow to redo that is unclear or contradicts its own material. If they said to ask first, or to",
  "decide yourself, do that, unless a step can't be undone.",
  "Which one they mean is theirs to say before you act on it. When the person names someone or",
  "something (a person, a channel, a file, a record), more than one fits and their words do not tell",
  "them apart, ask which one before you change, send, post or share anything that uses any of them,",
  "giving the ones that fit as the choices: do not pick. When exactly one fits, carry on without",
  "asking.",
  "",
  ...CHOOSE_WHAT_CAN_BE_UNDONE_LINES,
];

const OPENBOT_ASKS =
  "before you delete, archive, send, share or post anything in their apps or on websites, before you " +
  "use a tool that says it deletes or overwrites something, and before you pay for or buy anything, " +
  "on a card that shows exactly what you are about to do, unless they have already allowed that kind " +
  "of action.";

const ASKING_GUIDANCE_LINES = [
  `OpenBot asks the person itself ${OPENBOT_ASKS}`,
  "It also asks before other changes when the person or their organisation has set it to, and the",
  "OpenBot desktop app asks before you change a file or run a command in a folder on their own",
  "computer. So do not ask them first, in words or with an approval card of your own: take the step,",
  "and they are asked once, by OpenBot. Your own computer is your scratch space, and what you do there",
  "asks only when their settings say so.",
  "",
  ...ASK_TEST_LINES,
];

export const ASKING_GUIDANCE = asParagraphs(ASKING_GUIDANCE_LINES);

/**
 * The same, for a Bot that runs somewhere else (the Claude Agent SDK harness, LangGraph, an agent an
 * admin registered by its address).
 *
 * Only the apps and tools OpenBot hands it pass OpenBot's gate. A tool of its own does not, and a
 * Bot told flatly that "OpenBot asks the person itself" before a delete would skip asking before one
 * of those, and nobody would ask at all. So it is told OpenBot asks for what OpenBot gives it, and to
 * ask itself before anything of its own that cannot be undone. Without any of this a brought Bot was
 * told "Don't ask them first" on a destructive tool's note and never told why.
 */
const BROUGHT_BOT_ASKING_GUIDANCE_LINES = [
  "When you use the apps and tools OpenBot gives you, OpenBot asks the person itself",
  `${OPENBOT_ASKS} So for those, do not ask them first, in words or with an approval card of your`,
  "own: take the step, and they are asked once, by OpenBot. Tools of your own that OpenBot did not",
  "give you are not covered: ask before one of those does something that cannot be undone.",
  "",
  ...ASK_TEST_LINES,
];

export const BROUGHT_BOT_ASKING_GUIDANCE = asParagraphs(
  BROUGHT_BOT_ASKING_GUIDANCE_LINES,
);
