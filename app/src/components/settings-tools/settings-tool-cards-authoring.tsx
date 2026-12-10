import { CreateBotApproval, CreateBotCard } from "./create-bot-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";
import { WriteSkillApproval, WriteSkillCard } from "./write-skill-card";

/**
 * The cards for making a Bot and writing a skill by asking any Bot: `create_bot` (the Bots page's New
 * Bot) and `write_skill` (the Skills page's New skill). One file per tool beside this one, registered
 * here by the tool's name.
 */
export const authoringSettingsToolCards: SettingsToolCards = {
  create_bot: CreateBotCard,
  write_skill: WriteSkillCard,
};

/**
 * Their own bodies for the approval card: the Bot or the skill as it would be, with the whole of the
 * instructions it would follow, before anything is made.
 */
export const authoringSettingsApprovalBodies: SettingsApprovalBodies = {
  create_bot: CreateBotApproval,
  write_skill: WriteSkillApproval,
};
