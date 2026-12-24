/**
 * What a Bot in this box knows about its own hands.
 *
 * Read by the built-in agents, which append it to the role their tenant package gives them. A Bot's instructions about
 * its computer belong to the computer, not to one implementation: the tools are registered by the
 * surface and are on offer to every Bot alike, so a Bot told nothing about them is a Bot that
 * apologises for work it could have done. That is what happened to the built-in agents, which knew
 * only their role: asked to file an issue on a site it was not signed in to, one browsed to the page
 * and then said it could not, never calling `computer_request_help` to have a person sign in.
 *
 * ONE FILE PER SECTION. The text lives in `bot-prompt/`, one file per section of the prompt (named
 * for its tag, such as `how-to-work.ts` for `<how_to_work>`), and `bot-prompt/working.ts` puts the
 * working rules in their order. This module is the one every caller imports, and it re-exports the
 * same names it always has. `tests/bot-prompt-rendered.test.ts` pins every text these produce, for
 * every combination of inputs, so a change to one section shows in its snapshot and nowhere else.
 */
export {
  ANSWER_SHAPES,
  COMPONENT_GUIDANCE,
  textAnswersGuidance,
} from "./bot-prompt/answer-format";
export { artifactsGuidance } from "./bot-prompt/artifacts";
export {
  ASKING_GUIDANCE,
  BROUGHT_BOT_ASKING_GUIDANCE,
} from "./bot-prompt/asking";
export {
  type ComputerGuidance,
  type ComputerHolding,
  computerGuidance,
} from "./bot-prompt/computer";
export {
  CONTEXT_GATHERING_GUIDANCE,
  gathersOnce,
} from "./bot-prompt/context-gathering";
export { DATES_AND_STATE_GUIDANCE } from "./bot-prompt/dates-and-state";
export { delegatingGuidance } from "./bot-prompt/delegating";
export { DOCUMENT_GUIDANCE } from "./bot-prompt/documents";
export { promptSection } from "./bot-prompt/format";
export { GROUNDING_GUIDANCE, groundingGuidance } from "./bot-prompt/grounding";
export {
  HOW_TO_WORK_GUIDANCE,
  howToWorkGuidance,
} from "./bot-prompt/how-to-work";
export {
  IMPORTED_CONVERSATION_CONTEXT,
  IMPORTED_CONVERSATION_GUIDANCE,
  PERSON_CONTEXT,
  personGuidance,
} from "./bot-prompt/person";
export {
  DEFAULT_PROMPT_FORM,
  GPT_PROMPT_FORM,
  type PromptForm,
  promptFormFor,
} from "./bot-prompt/prompt-form";
export { REPLY_GUIDANCE } from "./bot-prompt/replies";
export {
  frameworkGuidance,
  modelGuidance,
  ROLE_SCOPE_GUIDANCE,
} from "./bot-prompt/role";
export { type RunMode, runModeGuidance } from "./bot-prompt/run-mode";
export {
  PROVENANCE_GUIDANCE,
  provenanceGuidance,
} from "./bot-prompt/sources";
export {
  ORCHESTRATION_GUIDANCE,
  subagentsGuidance,
} from "./bot-prompt/subagents";
export { todayGuidance } from "./bot-prompt/today";
export { DESTRUCTIVE_TOOL_NOTE, NO_ANSWER_CAME } from "./bot-prompt/tool-notes";
export { workingGuidance } from "./bot-prompt/working";
