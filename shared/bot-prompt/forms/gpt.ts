/**
 * The GPT form of the working rules' per-model lines (`PromptForm`, prompt-form.ts): OpenAI's way of
 * saying the same rules, told to a GPT model wherever it is served (`gathersOnce`,
 * context-gathering.ts, which says what was found and what OpenAI and Codex do).
 *
 * FROZEN. A connected Bot on a GPT model this deployment chose is told this form; the GPT harness
 * profile that says a line differently overrides it in its own file (shared/harness-profile/gpt.ts),
 * never here.
 */

import { asParagraphs } from "../format";
import type { PromptForm } from "../prompt-form";

/** Get enough context fast, then act: OpenAI's own `<context_gathering>` block, after how to work. */
const CONTEXT_GATHERING_LINES = [
  "Get enough context fast, then act. Start broad: one search with a few telling words, or several",
  "different searches together in one step, rather than many narrow variants one after another. Read",
  "the top results, and stop looking as soon as you can answer: when they agree, or name the items",
  "the request is about. Trust what a query returned about the records it found: a status, a date, an",
  "owner or a total in its rows is that record's own value, so do not open each record again to read",
  "it. Look again only when the answer still needs a fact, item, date, id or source you do not have;",
  "the person asked for every item or a full comparison; an item's content, not its fields, decides",
  "the answer; or a claim would otherwise rest on nothing. Never look again only to reword, add",
  "examples or back a detail the answer does not need, and never repeat a call whose result you",
  "already have. Use the fewest tool calls that give a correct, sourced answer, and never fewer.",
];

export const CONTEXT_GATHERING_GUIDANCE = asParagraphs(CONTEXT_GATHERING_LINES);

/*
 * GPT: the claim still needs a check that could have shown it false, said as that, not as a read of
 * every place (`gathersOnce`, context-gathering.ts).
 */
const NOTHING_ELSE_CLAIM_LINES = [
  "case in this run. A claim that nothing else is there needs a search or read that could have",
  "found it, such as the later messages after a question, not just its thread: a search you",
  "narrowed shows only what you narrowed it to. Report what you did, scoped to what you checked,",
  "and call anything you could not check",
];

/**
 * The grounding rule said to GPT: an item whose content decides the answer is still opened, and a
 * proxy (a title, an invite list, a preview) still never answers what is inside it; a field a query
 * returned for a record is that record's own value. FOUND IN THE PARITY RUNS (PX-53, GPT-6.1 Sol,
 * 12 Dec 2026): told a status is "never the answer" and to open "every item ... never a subset", GPT
 * opened 35 roadmap rows one by one to read the status and date the query had already returned for
 * each. OpenAI's 5.6 guide: decision rules for when to look, and another call "only when a required
 * fact ... is missing".
 */
const DECIDE_FROM_CONTENT_LINES = [
  "Decide from the content itself. When what you do with an item turns on what is in it (who spoke,",
  "what was asked, whether it is settled), open it and read that part. A title, invite list, sender,",
  "preview or someone's summary says which items to open, not what is in them: people join calls",
  "uninvited, summaries leave things out. A field a query returned for a record (its status, date or",
  "owner) is that record's own value: use it, and open the record only when the request turns on",
  "something the field does not hold. Open the sources the request names, and each item whose",
  "content decides the answer that your results have not already settled. When an item",
];

/**
 * How much to look up, said to GPT: no count to reach, and named items searched together where one
 * search finds them. FOUND IN THE PARITY RUNS (PX-57, GPT-6.1 Sol, 12 Dec 2026): "eight to twenty for
 * ... a brief. Search each item it names on its own" read as a quota, 63 Slack searches against
 * ChatGPT's 7, 23 of them empty. OpenAI's 5.6 guide: "start with one broad search", another "only when
 * a required fact ... is missing". How much to look up is said once, in `<context_gathering>`; this
 * keeps only what is about searching well (the 5.6 guide: state each rule once).
 */
const HOW_MUCH_LINES = [
  "Search for several named items at once where one search can find them, reword a search that",
  "misses, and read the page, not only its snippet.",
];

export const GPT_PROMPT_FORM: PromptForm = {
  // GPT gathers broadly unprompted: no push to explore (EXPLORE_BROADLY_LINES, forms/default.ts).
  exploreBroadly: [],
  nothingElseClaim: NOTHING_ELSE_CLAIM_LINES,
  decideFromContent: DECIDE_FROM_CONTENT_LINES,
  howMuchToLookUp: HOW_MUCH_LINES,
  afterHowToWork: [
    { tag: "context_gathering", text: CONTEXT_GATHERING_GUIDANCE },
  ],
};
