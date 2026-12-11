import {
  GetCodeCard,
  SaveCodeApproval,
  SaveCodeCard,
} from "./github-code-cards";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The cards for working on code on GitHub through the person's GitHub connection:
 * `get_code_from_github` (a repository or a pull request onto the Bot's computer) and
 * `save_code_to_github` (the Bot's commits back to a branch, asked first every time).
 */
export const githubSettingsToolCards: SettingsToolCards = {
  get_code_from_github: GetCodeCard,
  save_code_to_github: SaveCodeCard,
};

/** The save's own approval body: the whole plan, and the overwrite called out when it replaces history. */
export const githubSettingsApprovalBodies: SettingsApprovalBodies = {
  save_code_to_github: SaveCodeApproval,
};
