/**
 * Written by scripts/generate-mobile-shared.ts from shared/template-skills.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * Where a template's skills go on a Bot made from it, the same on every device: the web app's New Bot
 * (app/src/lib/skills/mutations.ts) and the phone's (through its copy, mobile/src/shared-copy) read this one rule,
 * so a template's skills land the same whichever app made the Bot.
 */
import type { BotTemplateSkill } from "./bot-templates";

/** A skill the person can see, as far as placing a template's skill needs it. */
export type KnownSkill = {
  slug: string;
  instructions: string;
  /** Whether the person may put it on their own Bots. */
  usableOnYourBots: boolean;
};

/** Where one of a template's skills goes on a Bot made from it. */
export type TemplateSkillPlace = {
  /** The slug the template gives it. */
  wanted: string;
  /** The slug the Bot is given it under: `wanted`, or the next free one when that is taken. */
  slug: string;
  /** A skill already there with the template's own instructions, offered as it is. */
  reused: boolean;
};

/** A slug's longest, as the API takes it (`SkillId`). */
const SLUG_LONGEST = 40;
/** How far past a taken slug to look for a free one: `whats-changed-2` up to this. */
const LAST_NUMBER = 20;

/**
 * The slugs a template's skill may go under, its own first, then numbered as a copy is:
 * `whats-changed`, `whats-changed-2`, `whats-changed-3`. Shortened to fit the API's 40 when a long
 * slug takes a number.
 */
function slugsFor(slug: string): string[] {
  const slugs = [slug];
  for (let number = 2; number <= LAST_NUMBER; number++) {
    const suffix = `-${number}`;
    const base = slug.slice(0, SLUG_LONGEST - suffix.length).replace(/-+$/, "");
    slugs.push(`${base}${suffix}`);
  }
  return slugs;
}

/**
 * Where a template's skill goes, given the skills the person can see.
 *
 * NEVER DROPPED, NEVER OVERWRITTEN, NEVER SWAPPED. A slug is one skill in an organization, so a
 * template skill whose slug is taken used to be left off the Bot, or the other skill put on in its
 * place, while New Bot named the template's. Now: a skill already there that IS the template's own
 * (the same instructions) and that the person may put on their Bots is offered as it is, so a second
 * Bot from the same template shares it. Any other skill under the slug stays exactly as it is, and
 * the template's is saved under the next free slug (`whats-changed-2`), the way an install keeps both
 * when a name is taken. `taken` holds slugs already given out, or refused by the server.
 *
 * Undefined only when every slug up to {@link LAST_NUMBER} is somebody else's.
 */
export function placeTemplateSkill(
  known: readonly KnownSkill[],
  skill: BotTemplateSkill,
  taken: ReadonlySet<string> = new Set(),
): TemplateSkillPlace | undefined {
  for (const slug of slugsFor(skill.slug)) {
    if (taken.has(slug)) continue;
    const there = known.find((each) => each.slug === slug);
    if (!there) return { wanted: skill.slug, slug, reused: false };
    if (
      there.usableOnYourBots &&
      there.instructions.trim() === skill.instructions.trim()
    )
      return { wanted: skill.slug, slug, reused: true };
  }
  return undefined;
}

/** Where each of a template's skills goes, in order, none two under one slug. */
export function placeTemplateSkills(
  known: readonly KnownSkill[],
  skills: readonly BotTemplateSkill[],
): TemplateSkillPlace[] {
  const taken = new Set<string>();
  return skills.flatMap((skill) => {
    const place = placeTemplateSkill(known, skill, taken);
    if (!place) return [];
    taken.add(place.slug);
    return [place];
  });
}
