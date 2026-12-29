/**
 * The working rules every Bot gets, assembled in their fixed order from the section files beside
 * this one. Adding, removing or reordering a section happens here.
 */

import { COMPONENT_GUIDANCE, textAnswersGuidance } from "./answer-format";
import { artifactsGuidance } from "./artifacts";
import { ASKING_GUIDANCE, BROUGHT_BOT_ASKING_GUIDANCE } from "./asking";
import { DATES_AND_STATE_GUIDANCE } from "./dates-and-state";
import { DOCUMENT_GUIDANCE } from "./documents";
import { promptSection } from "./format";
import { groundingGuidance } from "./grounding";
import { howToWorkGuidance } from "./how-to-work";
import { type PromptForm, promptFormFor } from "./prompt-form";
import { REPLY_GUIDANCE } from "./replies";
import { provenanceGuidance } from "./sources";
import { subagentsGuidance } from "./subagents";

/**
 * The working rules every Bot gets, in their fixed order, after its role: how to work, when to ask,
 * where answers come from, how to answer, how it delivers substantial work (for a run that holds the
 * artifact tools), how it reads dates against now, how long a reply is, what a spreadsheet or document looks like, when to use
 * subagents, and what untrusted content is.
 *
 * One list for both kinds of Bot, so a Bot behaves the same whatever framework runs it. A Bot OpenBot
 * runs and one somewhere else differ only in what OpenBot's gate covers (see
 * {@link BROUGHT_BOT_ASKING_GUIDANCE}). The untrusted-content line is the server's
 * (`untrusted-content.ts`), passed in so this module stays free of server code.
 */
export function workingGuidance(options: {
  brought?: boolean;
  untrusted: string;
  /**
   * The tools the run holds, for the sections that depend on them (`textAnswersGuidance`,
   * `artifactsGuidance`, `subagentsGuidance`), when this text is made for one run. Absent where it is one text for every
   * run (a brought Bot's standing role), which is told those sections per run beside it instead.
   */
  tools?: readonly { name: string }[];
  /**
   * The model the run answers on, where this deployment chose it, for a Bot told no profile: a GPT
   * model is told the rules in their GPT form (`promptFormFor`, prompt-form.ts). Absent (a connected
   * Bot that picks its own model, a standing role made once for every run), the default form.
   */
  model?: string;
  /**
   * The form a built-in Bot's harness profile tells it the rules in (shared/harness-profile), which
   * decides over `model`.
   */
  form?: PromptForm;
}): string[] {
  const form = options.form ?? promptFormFor(options.model);
  // A section in the form's own words where it has them (a harness profile's form), else the shared text.
  const own = form.sections ?? {};
  return [
    ...promptSection(
      "how_to_work",
      own.how_to_work ?? howToWorkGuidance({ form }),
    ),
    // A form's own sections after how to work: OpenAI's `<context_gathering>` in GPT's (forms/gpt.ts).
    ...form.afterHowToWork.flatMap((section) =>
      promptSection(section.tag, section.text),
    ),
    ...promptSection(
      "asking",
      options.brought
        ? BROUGHT_BOT_ASKING_GUIDANCE
        : (own.asking ?? ASKING_GUIDANCE),
    ),
    ...promptSection("grounding", own.grounding ?? groundingGuidance({ form })),
    ...promptSection("sources", own.sources ?? provenanceGuidance({ form })),
    ...promptSection("answer_format", COMPONENT_GUIDANCE),
    // Saving "answer in text" for always, for a run that holds the settings tool (answer-format.ts).
    ...textAnswersGuidance(options.tools ?? []),
    ...artifactsGuidance(options.tools ?? []),
    ...promptSection(
      "dates_and_state",
      own.dates_and_state ?? DATES_AND_STATE_GUIDANCE,
    ),
    ...promptSection("replies", own.replies ?? REPLY_GUIDANCE),
    ...promptSection("documents", DOCUMENT_GUIDANCE),
    ...subagentsGuidance(options.tools ?? []),
    ...promptSection("untrusted_content", options.untrusted),
  ];
}
