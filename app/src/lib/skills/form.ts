import { isDeclaredTool } from "@openbot/shared/app-tool-aliases";
import { RESEARCH_ROLES } from "@openbot/shared/research";
import { z } from "zod";
import type { SkillChange } from "@/lib/api/generated/model";
import { changedFields } from "@/lib/changed-fields";

/**
 * The four things a person decides about a skill.
 *
 * THE LIMITS MATCH THE SERVER'S PARSER EXACTLY, so a form that submits is a form that will be
 * accepted, and a rejection is shown next to the field that caused it rather than as a failed
 * request with a sentence at the top of the page.
 *
 * The slug pattern is `routes.ts`'s, character for character: lower-case letters, digits and
 * hyphens, starting and ending on an alphanumeric, 2 to 40 long. Loosening it here would only move
 * the refusal later, to a place where it reads as the save being broken.
 */
export const skillFormSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(1, "A command is required.")
    .regex(
      /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/,
      "Lower-case letters, numbers and hyphens, 2 to 40 characters.",
    ),
  title: z
    .string()
    .trim()
    .min(1, "A title is required.")
    .max(120, "Title must be 120 characters or fewer."),
  /** Optional on the server too, which is why there is no minimum here. */
  summary: z
    .string()
    .trim()
    .max(200, "The one-liner must be 200 characters or fewer."),
  instructions: z
    .string()
    .trim()
    .min(1, "Instructions are required. They are what the Bot follows."),
  /**
   * The tools this skill says it needs, as `<serverId>/<toolName>` refs.
   *
   * No minimum, and no validation of the refs themselves. A skill needing no tool is ordinary — most
   * are prose — and the server already refuses a ref it has never seen with a sentence naming it,
   * which is a better answer than anything this file could reconstruct about which tools exist.
   *
   * Part of the form rather than saved on press, unlike granting. What a skill needs is the author's
   * draft until they save it, so unticking one and closing the panel has to change nothing.
   */
  tools: z.array(z.string()),
});

export type SkillFormValues = z.infer<typeof skillFormSchema>;

/**
 * What a save of an existing skill sends (`updateSkill`): only what the person changed since the form
 * opened, never a field as the form read it (changed-fields.ts). Another tab, a teammate or a Bot may
 * have changed the skill since; sent back, this form's copy would undo theirs (a lost update).
 *
 * The tools it needs go one at a time, the ones ticked and the ones unticked here, not the whole list:
 * two people ticking different tools both keep theirs, as Jira's add and remove, GitHub's labels and
 * Microsoft Graph's assignments keep one person's item from another's.
 *
 * Text compares trimmed, as the server keeps it, so a space typed and taken out again is no change.
 */
export function skillChange(
  opened: SkillFormValues,
  now: SkillFormValues,
): SkillChange {
  const text = (values: SkillFormValues) => ({
    title: values.title.trim(),
    summary: values.summary.trim(),
    instructions: values.instructions.trim(),
  });
  const change = changedFields(text(opened), text(now)) as SkillChange;
  const before = new Set(opened.tools);
  const after = new Set(now.tools);
  const addTools = [...after].filter((ref) => !before.has(ref));
  const removeTools = [...before].filter((ref) => !after.has(ref));
  if (addTools.length > 0) change.addTools = addTools;
  if (removeTools.length > 0) change.removeTools = removeTools;
  return change;
}

export const emptySkillForm: SkillFormValues = {
  slug: "",
  title: "",
  summary: "",
  instructions: "",
  tools: [],
};

/**
 * The declared refs no connected server offers.
 *
 * WHY THIS EXISTS. The picker draws the tools of the servers this deployment has connected, and a
 * skill's declared set is not confined to those: a package ships skills declaring tools for
 * connectors nobody has added yet, and a person's own skill outlives the server it was written
 * against. Rendering only what matched meant the screen showed a subset of the declaration and
 * presented it as the whole thing — a skill needing two tools drew one, and nothing said the other
 * was there. Editing it silently kept a tool the author had just been shown they did not have.
 *
 * A wrong number on a screen somebody governs with is worse than no number, so the leftovers are
 * named rather than dropped. They are not an error: a ref for a connector that does not exist here
 * loads nothing, because the offer is intersected with the Bot's grants.
 */
export function undeclaredElsewhere(
  selected: readonly string[],
  offered: readonly string[],
): string[] {
  const roles = new Set(RESEARCH_ROLES.map((role) => role.ref));
  // Offered under another connector's name counts as offered: it is what the skill loads there.
  return selected.filter(
    (ref) =>
      !roles.has(ref) && !offered.some((one) => isDeclaredTool(ref, one)),
  );
}

/**
 * Whether the skill's declaration covers this offered tool: the same ref, or the same app tool under
 * another connector's name (`@openbot/shared/app-tool-aliases`), as the server loads it.
 */
export function declares(selected: readonly string[], ref: string): boolean {
  return selected.some((one) => isDeclaredTool(one, ref));
}
