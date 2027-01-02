/**
 * Written by scripts/generate-mobile-shared.ts from shared/skill-form.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * A SKILL'S FORM, HELD ONCE FOR EVERY APP: the command's pattern, the longest name and summary, and
 * what each field says when it refuses. The limits are the server's parser's exactly, so a form that is
 * sent is a form that is taken, and a refusal is said in the form. The web app's form reads this file
 * and OpenBot Mobile a copy of it (`bun run mobile:shared`). Each app kept its own words, and the phone
 * said "Give the skill a name." where the web said "A title is required."
 *
 * It imports nothing.
 */

/** A skill's command, what a person types after /: lower-case letters, digits and hyphens, 2 to 40 long. */
export const SKILL_SLUG = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;

/** The longest a skill's title may be, in characters. */
export const SKILL_TITLE_MAX = 120;

/** The longest a skill's one-line summary may be, in characters. Optional, so it has no least. */
export const SKILL_SUMMARY_MAX = 200;

/** What each field says when it refuses, in the order the form's fields are checked. */
export const SKILL_FORM_WORDS = {
  commandRequired: "A command is required.",
  commandShape: "Lower-case letters, numbers and hyphens, 2 to 40 characters.",
  titleRequired: "A title is required.",
  titleTooLong: `Title must be ${SKILL_TITLE_MAX} characters or fewer.`,
  summaryTooLong: `The one-liner must be ${SKILL_SUMMARY_MAX} characters or fewer.`,
  instructionsRequired:
    "Instructions are required. They are what the Bot follows.",
} as const;
