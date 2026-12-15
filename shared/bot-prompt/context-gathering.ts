/**
 * Section `<context_gathering>`, and which runs are told the GPT form of the working rules: get enough
 * context fast, stop when the results settle the answer, trust what a query returned.
 */

import { familyOf } from "../model-call-policy";
import { asParagraphs } from "./format";

/**
 * Whether a run on this model is told the working rules in their GPT form: the `<context_gathering>`
 * section, and the every-item, every-place and how-many-searches lines said as decision rules
 * instead of as orders to check everything. The model's family is read from the provider table
 * (`families` in shared/model-call-policy.json), so GPT on OpenAI's API, on a ChatGPT plan, behind a
 * router or on Bedrock is told the same. A run whose model nobody named (a connected Bot that picks
 * its own) is told the default form.
 *
 * FOUND IN THE PARITY RUNS (staging, GPT-6.1 Sol High, 12 Dec 2026). GPT made two to three times
 * ChatGPT's tool calls on the same tasks: PX-53 62 against 19, 35 of them opening rows the query had
 * already returned with the field asked about; PX-57 136 against about 50, 63 of them Slack searches
 * against about 7 (23 came back empty). Read call by call, the calls were the rules being followed:
 * "open every item that could qualify, never a subset", "a status ... never the answer", "eight to
 * twenty for ... a brief. Search each item it names on its own" and "a read of every place that
 * could hold it". Those lines were written against Claude, which "tends to get to work quickly"
 * (Anthropic's Opus 5.5 guide), and they stay as they are for Claude.
 *
 * WHAT OPENAI SAYS, AND WHAT CODEX DOES (read 12 Dec 2026). OpenAI's GPT-5 prompting guide: "GPT-5
 * is, by default, thorough and comprehensive when trying to gather context in an agentic
 * environment", and Cursor's "Be THOROUGH when gathering information. Make sure you have the FULL
 * picture" made it "overuse tools by calling search repetitively"; softening it fixed that
 * (developers.openai.com/cookbook/examples/gpt-5/gpt-5_prompting_guide, "Prompting for less
 * eagerness", whose `<context_gathering>` block this follows: "Get enough context fast ... stop as
 * soon as you can act", "Top hits converge", "run targeted searches in one parallel batch"). Its
 * GPT-5.6 guide, the newest on prompting this family: "For judgment calls, such as when to search
 * ... prefer decision rules", "start with one broad search", "Make another retrieval call only when a
 * required fact, owner, date, ID, or source is missing; the user asked for exhaustive coverage ...;
 * a specific artifact must be read; or an important claim would otherwise be unsupported", "Do not
 * search again only to improve phrasing", and "Resolve the request in the fewest useful tool loops,
 * but do not let loop minimization outrank correctness" (developers.openai.com/api/docs/guides/
 * prompt-guidance-gpt-5p6). Codex's own prompt for GPT (openai/codex `codex-rs/core/gpt_5_2_prompt.md`)
 * has no every-item rule and no paging rule. Claude Code is the standard everywhere else; here the
 * GPT model itself behaves differently, so its routes follow OpenAI.
 *
 * NOTHING INVENTED, STILL. The every-item lines bought grounding, and grounding stays: write only
 * what was read, a claim of none needs a search that could have found it, and the grounding check
 * holds any send or save whose link, id, address, speaker, time or amount nothing read gave (the
 * server's `plugins/grounding.ts`). What changes is only how much is looked at before answering.
 *
 * ABOUT AS LONG AS WHAT IT REPLACES. The softened lines are shorter than the ones they stand for, so
 * the GPT form of the rules adds about the length of this one section (OpenAI's 5.6 guide: leaner
 * prompts scored higher on fewer tokens).
 */
export function gathersOnce(model: string | undefined): boolean {
  return familyOf(model) === "gpt";
}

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
