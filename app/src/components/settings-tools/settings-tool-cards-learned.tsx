import {
  EditLearnedSkillApproval,
  EditLearnedSkillCard,
  ForgetLearnedSkillApproval,
  ForgetLearnedSkillCard,
  MoveLearnedSkillApproval,
  MoveLearnedSkillCard,
} from "./learned-skill-cards";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The cards for Bot admin's learned/ folder: `edit_learned_skill`, `forget_learned_skill` and
 * `move_learned_skill`. Each acts as the person, on a skill of the Bot's (for whoever may change the
 * Bot) or, for an edit or a forget, on the person's own. An edit asks on the approval card with each
 * file's diff; a forget, a move and an edit of the Bot's own skill ask every time and never run in a
 * routine. The answers on the approval card are the shared card's, read from the server's policy, so
 * these draw only what the change is.
 */
export const learnedSettingsToolCards: SettingsToolCards = {
  edit_learned_skill: EditLearnedSkillCard,
  forget_learned_skill: ForgetLearnedSkillCard,
  move_learned_skill: MoveLearnedSkillCard,
};

export const learnedSettingsApprovalBodies: SettingsApprovalBodies = {
  edit_learned_skill: EditLearnedSkillApproval,
  forget_learned_skill: ForgetLearnedSkillApproval,
  move_learned_skill: MoveLearnedSkillApproval,
};
