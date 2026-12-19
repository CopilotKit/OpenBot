/**
 * GPT's profile: a built-in Bot on a GPT model, wherever it is served. Owned by the GPT builder.
 *
 * Told the working rules in GPT's own words (gpt-rules.ts): the GPT form's lines (bot-prompt/forms/
 * gpt.ts, which a connected Bot on a GPT model this deployment chose is told), with how to work,
 * asking, grounding, sources and replies said in GPT's own sections, OpenAI's `<context_gathering>`
 * and `<task_completion>` after how to work, and each subject (asking or acting, a gap, a set, a
 * connect card, sources, the final check) stated once, in one section, with nothing later saying the
 * opposite. gpt-rules.ts says what OpenAI publishes and why.
 *
 * ROUND 1 (18 Dec 2026, GPT-6.2 Sol): three kinds of miss, each a rule in `<task_completion>` or
 * `<context_gathering>`. It stopped short of a step the person cleared, held back a whole delivery
 * for one missing input and asked again; it looked too little (one or two sources on research, a
 * count without the items); and asked to fix what broke a rule, it rewrote lines that broke none.
 * OpenAI's GPT-6.2 guide (developers.openai.com/api/docs/guides/latest-model/gpt-6.2-astra, "Task
 * completion"): "Avoid stopping to end the turn while the task is incomplete or if there is an
 * authorized next step you can take", "Make reasonable, reversible assumptions to carry work forward
 * and state them", and "When reviewing or editing existing content, preserve the author's content
 * and wording". The GPT-5.6 prompting guide (developers.openai.com/api/docs/guides/
 * prompt-guidance-gpt-5p6): "If required evidence is still missing, name the missing fact and use the
 * smallest useful fallback"; its "one broad search" rule is written "For ordinary Q&A", so the stop
 * early is scoped to a lookup.
 *
 * ROUND 2 (18 Dec 2026): the shared sections said after those rules still said the opposite, and GPT
 * follows the later instruction; and GPT, unlike Claude, is asked by OpenAI to check its work before
 * it ends. So GPT owns those sections (gpt-rules.ts).
 *
 * WHAT IT KEEPS. The less eager rules stay: start broad, trust what a query returned, never look
 * again only to reword, the fewest calls that give a correct answer. OpenBot's own approval card
 * still shows where the person's settings say so: a cleared step is taken and the card asks, never
 * the Bot in words. What only the person knows is still asked, never stood in for.
 */

import type { HarnessProfile } from "./types";
import { GPT_RULES_FORM } from "./gpt-rules";

export const GPT_PROFILE: HarnessProfile = {
  name: "gpt",
  prompt: GPT_RULES_FORM,
};
