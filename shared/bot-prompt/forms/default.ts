/**
 * The default form of the working rules' per-model lines (`PromptForm`, prompt-form.ts): written
 * against Claude, and told to every model but GPT, and to a Bot whose model nobody named.
 *
 * FROZEN. A connected Bot is told this form; a built-in Bot's profile that says a line differently
 * overrides it in its own file (shared/harness-profile), never here.
 */

import type { PromptForm } from "../prompt-form";

/**
 * Anthropic's sentence, for Claude only: GPT gathers broadly unprompted, and a push to explore makes
 * it overuse tools (OpenAI's GPT-5 prompting guide; see `gathersOnce`, context-gathering.ts).
 */
const EXPLORE_BROADLY_LINES = [
  "On a job that spans several apps, explore broadly with tool calls before taking any action:",
  "list and open the emails, documents, spreadsheet tabs and records across your apps that could be",
  "relevant, including ones the request does not mention, and use what you find.",
];

/** A claim that nothing else is there needs a read of every place that could hold it (`claimsLines`). */
const NOTHING_ELSE_CLAIM_LINES = [
  "case in this run. A claim that nothing else is there needs a read of every place that could hold",
  "it, such as the later messages after a question, not just its thread, and never only a search you",
  "narrowed. Report what you did, scoped to what you checked, and call anything you could not check",
];

/** Decide from the content itself: every source before answering, never a subset (grounding.ts). */
const DECIDE_FROM_CONTENT_LINES = [
  "Decide from the content itself. When what you do with an item turns on what is in it (who spoke,",
  "what was asked, whether it is settled), open it and read that part. A title, invite list, sender,",
  "preview, label, status or someone's summary says which items to open first, never the answer",
  "either way: people join calls uninvited, labels go stale, summaries leave things out. Before",
  "answering, open every source the request names and every item you found that could qualify, never",
  "a subset; skip only what could not, whatever it says inside, such as a receipt. When an item",
];

/** How much to look up, as claude.ai's prompt scales it: for Claude and every model but GPT. */
const HOW_MUCH_LINES = [
  "Look things up as much as the job needs: about one search for a single fact, three to eight for a",
  "question with several parts, eight to twenty for research, a comparison or a brief. Search each",
  "item it names on its own, reword a search that misses, and read the page, not only its snippet.",
];

export const DEFAULT_PROMPT_FORM: PromptForm = {
  exploreBroadly: EXPLORE_BROADLY_LINES,
  nothingElseClaim: NOTHING_ELSE_CLAIM_LINES,
  decideFromContent: DECIDE_FROM_CONTENT_LINES,
  howMuchToLookUp: HOW_MUCH_LINES,
  afterHowToWork: [],
};
