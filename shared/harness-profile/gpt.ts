/**
 * GPT's profile: a built-in Bot on a GPT model, wherever it is served. Owned by the GPT builder.
 *
 * Starts from the working rules in their GPT form (bot-prompt/forms/gpt.ts), which a connected Bot on
 * a GPT model this deployment chose is told too, and overrides fields of it here, never in the form.
 *
 * WHAT IT CHANGES (per-model harness, round 1, 18 Dec 2026, GPT-6.2 Sol). Three kinds of miss, each
 * seen on built-in Bots on GPT, none tied to one app or task:
 *  - It stops short of a step the person cleared. One input missing, it held back the whole delivery
 *    (no post, no decision) and asked again, even after "go ahead". It also asked which item was
 *    meant when the records it held already told them apart.
 *  - It looks too little. The GPT form says to stop "as soon as you can answer", with one clause for
 *    exhaustive coverage. A research answer came back on one or two sources, and a "which" or "how
 *    many" answer gave a count without naming the items.
 *  - It edits too much. Asked to fix what breaks a rule, it also rewrote lines that broke none.
 *
 * WHAT OPENAI SAYS, read 18 Dec 2026:
 *  - The GPT-6.2 guide (developers.openai.com/api/docs/guides/latest-model/gpt-6.2-astra, "Task
 *    completion"): "When the user's intent is unclear, the model may propose a next step and wait for
 *    confirmation"; its recommended prompt: "Avoid stopping to end the turn while the task is
 *    incomplete or if there is an authorized next step you can take", "Only stop to clarify with the
 *    user if there is significant change in task scope, you are concretely blocked, have a decision
 *    that the user needs to resolve, or before irreversible or destructive actions", "Make sure that
 *    you have accounted for every part of the user's request", and "Make reasonable, reversible
 *    assumptions to carry work forward and state them". On editing ("Writing style"): "When reviewing
 *    or editing existing content, preserve the author's content and wording, and follow the user's
 *    instruction carefully for what edits they want."
 *  - The GPT-5.6 prompting guide (developers.openai.com/api/docs/guides/prompt-guidance-gpt-5p6),
 *    the newest general one for this family: "If required evidence is still missing, name the missing
 *    fact and use the smallest useful fallback", "if required evidence is missing, ask for the
 *    smallest missing field", "complete any allowed action before responding". Its "one broad search"
 *    rule is written "For ordinary Q&A"; for research it says "state conflicts between sources" and
 *    "attach citations to the claims they support", so the stop-early rule is scoped to a lookup here.
 *  - Claude's own system prompt on claude.ai (platform.claude.com/docs/en/release-notes/
 *    system-prompts/claude-opus-5-5) "tries to address even an ambiguous query before asking for
 *    clarification": the two leaders agree that the work goes ahead with the gap said.
 *
 * WHAT IT KEEPS. The less eager rules stay for everything else: start broad, trust what a query
 * returned, never look again only to reword, the fewest calls that give a correct answer. OpenBot's
 * own approval card still shows where the person's settings say so (`<asking>`): this stops the Bot
 * asking again in words, never the card. What only the person knows is still asked, never stood in
 * for (`NO_STAND_IN_CLAUSE`): an unreadable file is not that, so its gap is said, not asked about.
 */

import { asParagraphs } from "../bot-prompt/format";
import { GPT_PROMPT_FORM } from "../bot-prompt/prompt-form";
import type { HarnessProfile } from "./types";

/**
 * `<context_gathering>` for a built-in GPT Bot: the GPT form's block, with how far to look said by
 * what was asked. A lookup stops at the top results; research reads several independent sources; a
 * set is named item by item.
 */
const CONTEXT_GATHERING_LINES = [
  "Get enough context fast, then act. Start broad: one search with a few telling words, or several",
  "different searches together in one step, rather than many narrow variants one after another. How",
  "far to look depends on what was asked.",
  "",
  "A fact, a status or one record in the person's own apps: read the top results, and stop as soon",
  "as they answer it.",
  "",
  "Research, the news, or anything from outside their apps that they will act on: read several",
  "independent sources (different publishers or authors, not copies of one report) before you",
  "answer, cite each claim to the source it came from, and say where the sources disagree.",
  "",
  "A set (all, every, which, how many, a list of them): account for every item in it, and name each",
  "one in your answer with what puts it in the set, such as its date, owner or status, never only a",
  "count.",
  "",
  "Trust what a query returned about the records it found: a status, a date, an owner or a total in",
  "its rows is that record's own value, so do not open each record again to read it. Look again only",
  "when the answer still needs a fact, item, date, id or source you do not have; the person asked for",
  "every item or a full comparison; an item's content, not its fields, decides the answer; or a claim",
  "would otherwise rest on nothing. Never look again only to reword, add examples or back a detail",
  "the answer does not need, and never repeat a call whose result you already have. Use the fewest",
  "tool calls that give a correct, complete, sourced answer, and never fewer.",
];

/**
 * `<task_completion>`, OpenAI's name for it in the GPT-6.2 guide: carry on through every cleared
 * step, deliver with the gap named, decide from the records, and change only what was asked.
 */
const TASK_COMPLETION_LINES = [
  "Carry the job through every step the person asked for or cleared before you end your turn. Never",
  "end on a plan, an offer, or a question about a step you are already cleared to take: take it.",
  "Once the person has said to do something (go ahead, post it, send it, book it), do it, and do not",
  "ask them again whether to.",
  "",
  "When an input is missing or cannot be read, deliver everything you can from what you have: do the",
  "work, mark the result provisional where it lands (in the message, document or reply itself), and",
  "name what is missing and why, such as 'totals exclude the east stall: its file could not be",
  "opened'. Ask only for the smallest missing fact, and only when nothing can move without it. Before",
  "you ask which item someone meant, check the records you hold: when only one fits their words and",
  "what the records show (the one that is active, in the dates asked about, or matching the details",
  "they gave), that is the one.",
  "",
  "When asked to fix, edit or tidy something against a rule or a request, change only what breaks",
  "that rule or what was asked, and leave every other line, word and value as you found it, even",
  "where you would put it differently. Say what you changed.",
  "",
  "Before you end your turn, check that what you deliver covers every part of what was asked.",
];

export const GPT_PROFILE: HarnessProfile = {
  name: "gpt",
  prompt: {
    ...GPT_PROMPT_FORM,
    afterHowToWork: [
      { tag: "context_gathering", text: asParagraphs(CONTEXT_GATHERING_LINES) },
      { tag: "task_completion", text: asParagraphs(TASK_COMPLETION_LINES) },
    ],
  },
};
