import { GetLearnedSkillsCard } from "./get-learned-skills-card";
import { GetMyMemoriesCard } from "./get-my-memories-card";
import { GetMySkillsCard } from "./get-my-skills-card";
import { ManageMemoryApproval, ManageMemoryCard } from "./manage-memory-card";
import { ManageSkillsApproval, ManageSkillsCard } from "./manage-skills-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";
import {
  ReviewLearnedSkillsApproval,
  ReviewLearnedSkillsCard,
} from "./review-learned-skills-card";

/**
 * The cards for skills, learned skills and memory: `manage_skills`, `get_my_skills`,
 * `review_learned_skills`, `get_learned_skills`, `manage_memory` and `get_my_memories`. One file per
 * tool beside this one, registered here by the tool's name.
 *
 * Each card reads the tool's structured output and the call's arguments, which carry everything it
 * draws (the skill, the Bots and teams it reaches, the memory or source, the screens), so it is the
 * same live and after a reload.
 */
export const skillsSettingsToolCards: SettingsToolCards = {
  manage_skills: ManageSkillsCard,
  get_my_skills: GetMySkillsCard,
  review_learned_skills: ReviewLearnedSkillsCard,
  get_learned_skills: GetLearnedSkillsCard,
  manage_memory: ManageMemoryCard,
  get_my_memories: GetMyMemoriesCard,
};

/**
 * Their own bodies for the approval card while the change waits: the same skill, Bots, memory or
 * source the card draws once it ran, and who it reaches, before anything is saved.
 */
export const skillsSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_skills: ManageSkillsApproval,
  review_learned_skills: ReviewLearnedSkillsApproval,
  manage_memory: ManageMemoryApproval,
};
