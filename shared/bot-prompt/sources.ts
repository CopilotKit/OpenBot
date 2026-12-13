/** Section `<sources>`: where an answer came from, said out loud, and how much to look up. */

import { asParagraphs } from "./format";

/**
 * Where an answer came from, said out loud.
 *
 * Asked "a customer made 12 cash deposits just under the reporting threshold, what is our
 * obligation", the compliance Bot answered at length and with confidence: file a SAR, $5,000 or
 * more, within 30 calendar days of initial detection, retain for 5 years. The audit trail for that
 * turn holds one row, the routing decision. No tool call, no source, and no sentence anywhere saying
 * the answer came from the model rather than from anything this deployment can reach.
 *
 * Several of those numbers may well be right, and that is the problem. A confident, plausible,
 * unsourced answer is indistinguishable from a confident, plausible, wrong one, and nothing marked
 * the difference on a question about whether to file, against what threshold, inside what deadline.
 *
 * One package's `knowledge` Bot had a rule against exactly this, written into its YAML by whoever
 * happened to think of it. The Bot whose whole subject is regulatory obligation did not, because
 * `remote-ag-ui` gets its role description and nothing else. A rule that important sitting in one
 * agent's YAML is a rule that will be missing from the next agent somebody adds, so it lives here
 * and every Bot gets it.
 *
 * The last paragraph is not padding. An earlier attempt at this told Bots to go and find a source,
 * and they went hunting the open web and looped on a government 404 page, which is worse than the
 * problem: an unsourced answer marked as unsourced is honest, and a hunt for one is a Bot that
 * never answers. The instruction is to say where the answer came from, not to go looking.
 *
 * A search tool is the exception, and the line that says so is what lets one be used. Without it,
 * a Bot holding Exa still charted GDP figures from memory, because this paragraph told it not to
 * look.
 *
 * HOW MUCH TO LOOK UP SCALES WITH THE JOB (parity round 4, from Claude's own prompt). This paragraph
 * used to say "this is not an instruction to go looking", and the research guidance on the grants
 * said "a search or two ... then answer". Dogfooding's commonest miss after giving up was a wrong or
 * partial answer (18 mentions), and the brief-writing tasks of the side by side (PX-01, PX-02) came
 * back short until narrower rules fixed them one by one. claude.ai's prompt for Opus 5.5 scales it
 * ("1 for a single fact; 3–8 for medium tasks; 8–20 for deeper or broader questions"), searches each
 * named item on its own, and stops "when every part of the answer is grounded in something you
 * retrieved"; it also tells the model to "rule the alternatives in or out against the most specific
 * facts available, rather than only gathering more support for the one you currently favor", which
 * is the PX-48 miss (a draft from a silent call when a recorded one was the day before). Round 4 found
 * the same miss again (R15): the alternatives were tested only within a list the Bot had already
 * narrowed, and not against the source the request named, so the test now runs over the whole list
 * read and names that source as one of the facts. Anthropic's
 * prompting guide asks for the same in research ("develop several competing hypotheses"). The stop
 * condition is itself the bound, and the 404 loop stays ruled out: an unsourced answer still says so,
 * and nobody hunts the web page after page for something to cite. Said here, in the role every Bot
 * gets, rather than with a search provider's tools, because a Bot reads its apps and a connected Bot
 * holds search tools of its own.
 *
 * Citing is in words, not tool ids: a Bot answered "Confirmed via `GMAIL_GET_PROFILE`", which tells
 * the person nothing and reads as a debug log. The rule for that is the reply rules' plain-words
 * paragraph, which covers every reply, not only a citation; see {@link REPLY_GUIDANCE}.
 *
 * So is addressing them: these instructions call the user "the person" throughout, and a Bot said it
 * back to them, "...without digging into turn-by-turn, which the person didn't ask for". That is
 * said once, with the other words a Bot never writes to them (`CLEAN_OUTPUT_LINES`).
 */
/** How much to look up, as claude.ai's prompt scales it: for Claude and every model but GPT. */
const HOW_MUCH_LINES = [
  "Look things up as much as the job needs: about one search for a single fact, three to eight for a",
  "question with several parts, eight to twenty for research, a comparison or a brief. Search each",
  "item it names on its own, reword a search that misses, and read the page, not only its snippet.",
];

/**
 * How much to look up, said to GPT (`gathersOnce`, context-gathering.ts): no count to reach, and
 * named items searched together where one search finds them. FOUND IN THE PARITY RUNS (PX-57,
 * GPT-6.1 Sol, 12 Dec 2026): "eight to twenty for ... a brief. Search each item it names on its own"
 * read as a quota, 63 Slack searches against ChatGPT's 7, 23 of them empty. OpenAI's 5.6 guide:
 * "start with one broad search", another "only when a required fact ... is missing". How much to look
 * up is said once, in `<context_gathering>`; this keeps only what is about searching well (the 5.6
 * guide: state each rule once).
 */
const GPT_HOW_MUCH_LINES = [
  "Search for several named items at once where one search can find them, reword a search that",
  "misses, and read the page, not only its snippet.",
];

function provenanceLines(gpt: boolean): string[] {
  return [
    "Say where an answer came from. Cite what you read with your tools, with a link to it when it has",
    "one, in your reply and in anything you write from it.",
    "When you answer from your own knowledge instead, say so in a line; never dress that up as looked",
    "up here.",
    "Cite in plain words, as the reply rules below say.",
    "",
    "This matters most for the answers people act on: a threshold, a deadline, a filing obligation, a",
    "figure, a rule you present as this organisation's. Never state one as established here unless you",
    "read it somewhere you can name. Saying 'I have not checked this against your",
    "own policy or the current regulation' costs a sentence; being confidently wrong costs far more.",
    "",
    ...(gpt ? GPT_HOW_MUCH_LINES : HOW_MUCH_LINES),
    "Stop when every part of your answer rests on something you read. When more than one answer could",
    "fit, test each in the whole list you read against the most specific facts in the request (such",
    "as the source named) before you settle, rather than only backing the one you favour.",
    "If nothing you can reach covers the question, answer as well as you can and mark it plainly as",
    "unverified: never hunt the open web page after page for something to cite.",
    "",
    "A chart is the most confident-looking answer you can give, so it carries its origin on its face.",
    "Before charting figures that change over time (prices, statistics, rankings, results), look them up",
    "with a search tool if you hold one, and list what you read as the chart's sources. If you charted",
    "them from your own knowledge, say so in the chart's basis.",
  ];
}

export function provenanceGuidance(options: { gpt?: boolean } = {}): string {
  return asParagraphs(provenanceLines(options.gpt === true));
}

/** Where answers come from, as every model but GPT is told it (`provenanceGuidance`). */
export const PROVENANCE_GUIDANCE = provenanceGuidance();
