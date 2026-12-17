import {
  EditLearnedSkillApproval,
  EditLearnedSkillCard,
  ForgetLearnedSkillApproval,
  ForgetLearnedSkillCard,
} from "./learned-skill-cards";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The cards for Bot Admin's learned/ folder: `edit_learned_skill` and `forget_learned_skill`. Both
 * act as the person, on a skill of the Bot's (for whoever may change the Bot) or on the person's own.
 * An edit asks on the approval card with each file's diff; a forget is a delete, so it asks every
 * time and never runs in a routine (the server's closed policy says so; the card needs nothing more).
 */
export const learnedSettingsToolCards: SettingsToolCards = {
  edit_learned_skill: EditLearnedSkillCard,
  forget_learned_skill: ForgetLearnedSkillCard,
};

export const learnedSettingsApprovalBodies: SettingsApprovalBodies = {
  edit_learned_skill: EditLearnedSkillApproval,
  forget_learned_skill: ForgetLearnedSkillApproval,
};
