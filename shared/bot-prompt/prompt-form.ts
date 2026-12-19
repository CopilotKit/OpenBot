/**
 * The parts of the working rules that are said differently to different models: one `PromptForm`
 * per form, each a plain object of the line blocks that differ. Every other line of the rules is the
 * same for every model and stays in its section file.
 *
 * TWO FORMS TODAY, BOTH FROZEN HERE. The default form (`forms/default.ts`), written against Claude
 * and told to every model but GPT, and the GPT form (`forms/gpt.ts`), OpenAI's way of saying the same
 * rules (`gathersOnce`, context-gathering.ts). A Bot a person connects is told one of these two by its
 * model (`promptFormFor`), and nothing else ever changes what it is told.
 *
 * A BUILT-IN BOT IS TOLD ITS HARNESS PROFILE'S FORM (shared/harness-profile): Claude's, GPT's or the
 * shared default one, each starting as the form its model was told before profiles existed. A profile
 * that says its rules differently overrides fields in its own file (harness-profile/claude.ts,
 * harness-profile/gpt.ts), never here, so a connected Bot is told what it always was.
 */

import { DEFAULT_PROMPT_FORM } from "./forms/default";
import { GPT_PROMPT_FORM } from "./forms/gpt";
import { gathersOnce } from "./context-gathering";

export type PromptForm = {
  /** `<how_to_work>`: said after "look before you change anything", to explore before acting. */
  readonly exploreBroadly: readonly string[];
  /**
   * `<how_to_work>`: the middle of the claims rule, what a claim that nothing else is there needs,
   * from "case in this run." up to "and call anything you could not check".
   */
  readonly nothingElseClaim: readonly string[];
  /** `<grounding>`: deciding from the content itself, up to "When an item". */
  readonly decideFromContent: readonly string[];
  /** `<sources>`: how much to look up. */
  readonly howMuchToLookUp: readonly string[];
  /** Sections said straight after `<how_to_work>`, each its tag and its text, in order. */
  readonly afterHowToWork: readonly {
    readonly tag: string;
    readonly text: string;
  }[];
  /**
   * Whole sections said in this form's own words, by tag, in place of the shared text, in the same
   * place in the order. Neither frozen form has any: only a harness profile's own form
   * (shared/harness-profile) says a whole section its own way, so a connected Bot is told the shared
   * text. `asking` replaces the built-in Bot's text only; a brought Bot's stays.
   */
  readonly sections?: Readonly<Partial<Record<WorkingSectionTag, string>>>;
};

/** The working-rule sections a form can say in its own words (`PromptForm.sections`). */
export type WorkingSectionTag =
  | "how_to_work"
  | "asking"
  | "grounding"
  | "sources"
  | "dates_and_state"
  | "replies";

/**
 * The form a Bot on `model` is told where nobody chose a profile for it (a Bot a person connects,
 * on a model this deployment chose): GPT's on a GPT model, the default on every other model and on
 * none.
 */
export function promptFormFor(model: string | undefined): PromptForm {
  return gathersOnce(model) ? GPT_PROMPT_FORM : DEFAULT_PROMPT_FORM;
}

export { DEFAULT_PROMPT_FORM, GPT_PROMPT_FORM };
