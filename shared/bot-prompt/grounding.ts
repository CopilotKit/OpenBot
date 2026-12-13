/** Section `<grounding>`: decide from the content itself, and write only what was read. */

import { asParagraphs } from "./format";

/**
 * Decide from the content itself, and write only what was read: the grounding section, said to every
 * Bot alike, in its own section ("grounding") just before where answers come from.
 *
 * FOUND IN THE RE-MEASURE WITH CLAUDE (2026-12-04, both on Claude Opus 5.5, every round-1 fix in).
 * Asked for the week's calls where someone from outside the company spoke, a Bot listed all 28
 * recordings, then kept the nine "that include people from outside" by their invite lists, read only
 * those, and filed three customer calls under "internal only": their outside speakers had joined on a
 * forwarded link and were on no invite. Two of five qualifying calls were posted, and the answer read
 * as complete. Claude missed the same calls. On the same day a drafted follow-up thanked a customer
 * "for the kind words about the partnership", about a call with no transcript: nothing the Bot read
 * said it. Measured live (a live test of the server's) on a thank-you note
 * for a talk nobody wrote down, the Bot wrote that the talk "resonated" and gave "exactly what our
 * audience was hoping for"; on a follow-up from a silent call, that "we went through the three
 * options".
 *
 * ONE KIND, NOT TWO TASKS. Both are a claim the Bot never read: one about which item is which, made
 * from what an app shows about an item (its title, invite list, sender, preview, label, status or
 * someone's summary) instead of the item; one about what happened, made up because a message reads
 * better with it. So the rule names the proxies by kind and the claims by kind, and no app, tool or
 * source. A proxy is still the way in: it says which items to open, and where an item cannot be
 * opened (a silent recording, a message that will not load) it is all there is, so the decision
 * stands on it and the answer says it did. A long list is no reason to sort by its labels and open
 * only what they point to: that is exactly how three calls went missing. Only what plainly could not
 * qualify, whatever it says inside, is left unopened (a receipt, when the question is what a person
 * asked), so the rule does not turn every question about a busy inbox into a read of all of it.
 *
 * WHAT CLAUDE DOES, AND SO WHAT THIS SAYS. Anthropic's prompting guide gives agents an
 * `<investigate_before_answering>` rule ("Never speculate about code you have not opened ... Never
 * make any claims about code before investigating"); this is the same rule for a person's apps. Its
 * guide to reducing hallucinations says to let the model say it does not know, to restrict it to the
 * sources it was given, and to check a draft claim by claim: "find a direct quote ... If you can't
 * find a supporting quote for a claim, remove that claim", marking the gap with brackets, which is the
 * placeholder here. Its Opus 5.5 guide says the model "tends to get to work quickly" and that telling
 * it to open what could be relevant before acting completes more multi-app work. Anthropic's
 * Citations API does the same check in the platform, but only over documents handed to the model in
 * its own format, which a Bot connected over plain AG-UI never sees, so the rule is said here, where
 * every Bot reads it, and the one read-through is bounded ("once") because Anthropic found open-ended
 * verify instructions make its newest models over-check.
 *
 * "NOT FOUND" ONLY AFTER A SEARCH THAT COULD HAVE FOUND IT (round 3, re-measured on staging). Asked
 * where a roadmap's plans stood, a Bot said "I found no item for the $5/month self-serve plan", which
 * was there and Complete. Its one search for it was a query whose pattern could not match the title
 * (`LIKE '%\$5%'`, the backslash taken literally), and its other reads had left Complete items out.
 * Nothing in the result said the search was wrong: an empty answer looks the same either way. So
 * the rule is about the claim, for any search in any app: an empty result from one wording, a
 * filtered list or one page proves nothing, and the Bot tries the words the thing may go by, or
 * reads the whole list, before it says something is missing. Since round 4 that is said once, in
 * the claims rule (`claimsLines`), with the other words to try (`HOW_TO_WORK_LINES`), as one case
 * of a claim that stands on a check that could have shown it false. Anthropic's account of its research
 * agents found they "default to overly long, specific queries that return few results" and told
 * them to start wide and narrow; its tool-writing guide asks for "many small and targeted searches".
 *
 * EVERY SOURCE, BEFORE ANSWERING, NEVER A SUBSET (2026-12-12, the server's recorded
 * `read-the-source` run on Claude Opus 5.5). Told to "open every item that could qualify, however
 * long the list", the Bot still read the invite lists, opened only the calls with an outside invitee,
 * judged the rest "plainly" internal and posted 3 of 5. So the rule is said as the leaders say it:
 * Anthropic's `<investigate_before_answering>` ("you MUST read the file before answering ... Never make
 * any claims ... before investigating", Prompting best practices), named as the thing that happens
 * before the answer and over the whole set the request or the run turned up, with the loophole word
 * ("plainly") gone. OpenAI's GPT-6.3 guide says the same of a partial job: finish the rest and say
 * what could not be done. Room for it came from this section and the reply rules, so a Bot's first
 * call is no longer (e2e prefix budget).
 *
 * NOT A JUDGE. The unfinished-ending check reads how a turn ended, from a few hundred characters of
 * each result; it cannot hold a draft against everything the turn read, and Claude's own products
 * run no grader on a person's turn. A check that could would be a second model rereading every
 * source on every turn.
 */
const DECIDE_FROM_CONTENT_LINES = [
  "Decide from the content itself. When what you do with an item turns on what is in it (who spoke,",
  "what was asked, whether it is settled), open it and read that part. A title, invite list, sender,",
  "preview, label, status or someone's summary says which items to open first, never the answer",
  "either way: people join calls uninvited, labels go stale, summaries leave things out. Before",
  "answering, open every source the request names and every item you found that could qualify, never",
  "a subset; skip only what could not, whatever it says inside, such as a receipt. When an item",
];

/**
 * The same rule said to GPT (`gathersOnce`, context-gathering.ts): an item whose content decides the
 * answer is still opened, and a proxy (a title, an invite list, a preview) still never answers what
 * is inside it; a field a query returned for a record is that record's own value. FOUND IN THE
 * PARITY RUNS (PX-53, GPT-6.1 Sol, 12 Dec 2026): told a status is "never the answer" and to open
 * "every item ... never a subset", GPT opened 35 roadmap rows one by one to read the status and date
 * the query had already returned for each. OpenAI's 5.6 guide: decision rules for when to look, and
 * another call "only when a required fact ... is missing".
 */
const GPT_DECIDE_FROM_CONTENT_LINES = [
  "Decide from the content itself. When what you do with an item turns on what is in it (who spoke,",
  "what was asked, whether it is settled), open it and read that part. A title, invite list, sender,",
  "preview or someone's summary says which items to open, not what is in them: people join calls",
  "uninvited, summaries leave things out. A field a query returned for a record (its status, date or",
  "owner) is that record's own value: use it, and open the record only when the request turns on",
  "something the field does not hold. Open the sources the request names, and each item whose",
  "content decides the answer that your results have not already settled. When an item",
];

function groundingLines(gpt: boolean): string[] {
  return [
    ...(gpt ? GPT_DECIDE_FROM_CONTENT_LINES : DECIDE_FROM_CONTENT_LINES),
    ...WRITE_ONLY_WHAT_YOU_READ_LINES,
  ];
}

const WRITE_ONLY_WHAT_YOU_READ_LINES = [
  "cannot be read, decide from what you have and, in your answer, never in a line while you work, say",
  "which items you decided that way, and on what: 'no transcript, so I went by the invite list'.",
  "",
  "Write only what you read. Every fact in your reply or in anything you draft, send, post or save",
  "comes from something you read in this conversation: what happened, what someone said, felt or",
  "agreed, a figure, a date, a name, a commitment. Add nothing to sound",
  "warm: thanks for kind words nobody recorded, or a talk that 'resonated', are made up. A plan for a",
  "meeting is no record of it: with no record, say nothing of what was covered or agreed there. Where",
  "a message needs what only the person knows, leave a placeholder in square brackets and say what to",
  "fill in. Before you hand over or send what you wrote, read it once against your sources and take",
  "out any fact nothing supports.",
];

export function groundingGuidance(options: { gpt?: boolean } = {}): string {
  return asParagraphs(groundingLines(options.gpt === true));
}

/** The rule as every model but GPT is told it (`groundingGuidance`). */
export const GROUNDING_GUIDANCE = groundingGuidance();
