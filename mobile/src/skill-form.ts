/**
 * Writing a skill from the phone: who may change which skill, and the form as the request `replaceSkill` takes.
 *
 * The limits and the words a refusal says are the web app's, from shared/skill-form.ts, which match the server's own: a
 * form that is sent is a form that is taken, and a mistake is said beside the form rather than as a refused request.
 *
 * Imports nothing that needs a phone, so it can be tested.
 */
import type { Skill, SkillChange, SkillInput } from "./api/generated/model";
import {
  SKILL_FORM_WORDS,
  SKILL_SLUG,
  SKILL_SUMMARY_MAX,
  SKILL_TITLE_MAX,
} from "./shared-copy/skill-form";

/** A skill's command, what a person types after /: lower-case letters, digits and hyphens, 2 to 40 long. */
export { SKILL_SLUG };

/** What the person types into the form. */
export type SkillForm = {
  slug: string;
  title: string;
  summary: string;
  instructions: string;
};

export const EMPTY_SKILL_FORM: SkillForm = {
  slug: "",
  title: "",
  summary: "",
  instructions: "",
};

/** The form filled with a skill, to change it. */
export function formOf(
  skill: Pick<Skill, "slug" | "title" | "summary" | "instructions">,
): SkillForm {
  return {
    slug: skill.slug,
    title: skill.title,
    summary: skill.summary ?? "",
    instructions: skill.instructions,
  };
}

/** A command made from a name, for a new skill whose command the person hasn't typed: "Daily standup" as daily-standup. */
export function slugFrom(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

/**
 * The form as the server takes it, under its command, or what is wrong with it.
 *
 * - A new skill's command must not be one the person can already see: the same command rewrites the skill that has
 *   it, and a new skill must never quietly replace one.
 * - A change to a skill, where the server says `partialSkillChanges`, is `change` for `updateSkill`: only the fields
 *   that differ from the form as it `opened`, never one as this screen read it, which the web app or another phone
 *   may have changed since (a lost update). Its tools are never sent: the phone doesn't change them. Every major
 *   API's partial update works this way (Google AIP-134, Microsoft Graph, GitHub, Notion, Stripe).
 * - Otherwise `body` for `replaceSkill`, the whole skill, as a server older than `updateSkill` needs. `tools` is what
 *   the skill named before, sent as it was: an empty list would clear them.
 */
export function skillRequest(
  form: SkillForm,
  {
    creating,
    taken = [],
    tools = [],
    opened,
    partial = false,
  }: {
    creating: boolean;
    taken?: readonly string[];
    tools?: readonly string[];
    /** The form as it opened, for a change: what a field is compared with. */
    opened?: SkillForm;
    /** The server's `partialSkillChanges`. */
    partial?: boolean;
  },
):
  | { slug: string; body: SkillInput }
  | { slug: string; change: SkillChange }
  | { error: string } {
  const slug = form.slug.trim();
  const title = form.title.trim();
  const summary = form.summary.trim();
  const instructions = form.instructions.trim();
  // The web app's form's first refusal, field by field in its order, in its words.
  if (creating) {
    if (!slug) return { error: SKILL_FORM_WORDS.commandRequired };
    if (!SKILL_SLUG.test(slug)) return { error: SKILL_FORM_WORDS.commandShape };
    if (taken.includes(slug))
      return {
        error: `A skill already uses /${slug}. Pick another command.`,
      };
  }
  if (!title) return { error: SKILL_FORM_WORDS.titleRequired };
  if (title.length > SKILL_TITLE_MAX)
    return { error: SKILL_FORM_WORDS.titleTooLong };
  if (summary.length > SKILL_SUMMARY_MAX)
    return { error: SKILL_FORM_WORDS.summaryTooLong };
  if (!instructions) return { error: SKILL_FORM_WORDS.instructionsRequired };
  if (!creating && partial && opened) {
    const change = {} as SkillChange;
    if (title !== opened.title.trim()) change.title = title;
    if (summary !== opened.summary.trim()) change.summary = summary;
    if (instructions !== opened.instructions.trim())
      change.instructions = instructions;
    return { slug, change };
  }
  return {
    slug,
    body: { title, summary, instructions, tools: [...tools] },
  };
}

/**
 * Whether the person may change or delete a skill here, by the web app's rule: their own skill, and in the personal
 * edition the skills written for every Bot too, which are the one person's. The organization's skills are an admin's,
 * changed in OpenBot on the computer. `personId` is unknown until it is read, and then nothing is offered.
 */
export function mayChange(
  skill: Pick<Skill, "ownerId">,
  {
    personId,
    edition,
  }: { personId: string | undefined; edition: string | undefined },
): boolean {
  if (skill.ownerId === null) return edition === "personal";
  return personId !== undefined && skill.ownerId === personId;
}
