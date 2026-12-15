/**
 * The working rules every Bot gets, assembled in their fixed order from the section files beside
 * this one. Adding, removing or reordering a section happens here.
 */

import { COMPONENT_GUIDANCE, textAnswersGuidance } from "./answer-format";
import { artifactsGuidance } from "./artifacts";
import { ASKING_GUIDANCE, BROUGHT_BOT_ASKING_GUIDANCE } from "./asking";
import { DATES_AND_STATE_GUIDANCE } from "./dates-and-state";
import { DOCUMENT_GUIDANCE } from "./documents";
import { CONTEXT_GATHERING_GUIDANCE, gathersOnce } from "./context-gathering";
import { promptSection } from "./format";
import { groundingGuidance } from "./grounding";
import { howToWorkGuidance } from "./how-to-work";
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
   * The model the run answers on, where this deployment chose it: a GPT model is told the rules in
   * their GPT form (`gathersOnce`, context-gathering.ts). Absent (a connected Bot that picks its own
   * model, a standing role made once for every run), the default form.
   */
  model?: string;
}): string[] {
  const gpt = gathersOnce(options.model);
  return [
    ...promptSection("how_to_work", howToWorkGuidance({ gpt })),
    // OpenAI's own block for how GPT gathers context, after how to work (context-gathering.ts).
    ...(gpt
      ? promptSection("context_gathering", CONTEXT_GATHERING_GUIDANCE)
      : []),
    ...promptSection(
      "asking",
      options.brought ? BROUGHT_BOT_ASKING_GUIDANCE : ASKING_GUIDANCE,
    ),
    ...promptSection("grounding", groundingGuidance({ gpt })),
    ...promptSection("sources", provenanceGuidance({ gpt })),
    ...promptSection("answer_format", COMPONENT_GUIDANCE),
    // Saving "answer in text" for always, for a run that holds the settings tool (answer-format.ts).
    ...textAnswersGuidance(options.tools ?? []),
    ...artifactsGuidance(options.tools ?? []),
    ...promptSection("dates_and_state", DATES_AND_STATE_GUIDANCE),
    ...promptSection("replies", REPLY_GUIDANCE),
    ...promptSection("documents", DOCUMENT_GUIDANCE),
    ...subagentsGuidance(options.tools ?? []),
    ...promptSection("untrusted_content", options.untrusted),
  ];
}
