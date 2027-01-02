import { queryOptions } from "@tanstack/react-query";
import { everyPage } from "@/lib/api/every-page";
import type { Skill as ApiSkill, SkillFile } from "@/lib/api/generated/model";
import { listSkills } from "@/lib/api/generated/skills/skills";
import { organizationId } from "@/lib/api/request";
import { afterFirstContent } from "@/lib/request-lanes";

/**
 * A skill as the screens read it: a named instruction a person runs with `/`.
 *
 * The caller sees their own skills, the ones granted to a team they are in, and the organization's
 * that are granted to no team; an admin sees every skill.
 */
export type Skill = {
  /** The same as `slug`, which is the skill's address. */
  id: string;
  slug: string;
  /** Whose it is. Null means the organization's: an admin looks after it. */
  ownerUserId: string | null;
  title: string;
  summary: string;
  instructions: string;
  /** The Bots that offer it, by id. */
  grantedTo: string[];
  /**
   * The tools this skill says it needs, as `<appId>/<toolName>` refs.
   *
   * A declaration, not a grant, and the difference is the whole reason anybody may write a skill:
   * naming a tool here cannot make it callable. Selection intersects this with what the Bot was
   * granted, so a skill naming a tool its Bot does not hold selects the skill and loads nothing.
   */
  tools: string[];
  /**
   * Whether the caller may put it on a Bot they own: their own skill, or one granted to a team they
   * are in. The server's answer, so a Bot's Skills page offers exactly what the grant would allow.
   */
  usableOnYourBots: boolean;
  /**
   * For the caller's own skill, the Bots of theirs it was switched off for: not offered there, in
   * their own conversations either. Every other Bot of theirs offers it to them, in `grantedTo` or
   * not, where the server says `skillsReachEveryBot`. Empty for any other skill and from an older
   * server.
   */
  switchedOffOn?: string[];
  /**
   * The files that came with an uploaded or imported skill, SKILL.md first. A Bot that offers the
   * skill finds them on its computer under `skills/<slug>/`. Empty for a skill written here.
   */
  files?: SkillFile[];
  /**
   * Where it was brought in from: `skill-upload` for a SKILL.md folder or zip, otherwise the
   * assistant it came over from (`claude`, `chatgpt`, …). Null for a skill written here.
   */
  importedFrom?: string | null;
};

/** How a skill came to be, as its row and its page say it. */
export type SkillOrigin = "written" | "uploaded" | "imported";

/**
 * Written here, uploaded as a SKILL.md folder or zip, or imported from another assistant. A source
 * this app doesn't know yet is still an import (the API's enum grows).
 */
export function skillOrigin(skill: Pick<Skill, "importedFrom">): SkillOrigin {
  if (!skill.importedFrom) return "written";
  return skill.importedFrom === "skill-upload" ? "uploaded" : "imported";
}

/** The skill's files with SKILL.md first, whatever order they arrived in. */
export function skillFiles(skill: Pick<Skill, "files">): SkillFile[] {
  const files = skill.files ?? [];
  return [
    ...files.filter((file) => file.path === "SKILL.md"),
    ...files.filter((file) => file.path !== "SKILL.md"),
  ];
}

/**
 * Under the plugins root on purpose: a Bot's grant of a skill is written through the plugins grants,
 * and invalidating those must refresh which Bots each skill shows as offering it.
 */
export const skillKeys = {
  all: ["plugins", "skills"] as const,
  list: () => ["plugins", "skills", "list"] as const,
};

/** One skill in the shape the screens read. */
export function skillRecord(skill: ApiSkill): Skill {
  return {
    id: skill.slug,
    slug: skill.slug,
    ownerUserId: skill.ownerId,
    title: skill.title,
    summary: skill.summary,
    instructions: skill.instructions,
    grantedTo: skill.botIds,
    tools: skill.tools,
    usableOnYourBots: skill.usableOnYourBots,
    switchedOffOn: skill.switchedOffOn ?? [],
    files: skill.files ?? [],
    importedFrom: skill.importedFrom ?? null,
  };
}

/**
 * Every skill the caller may see, every page read, by title and then slug. After what a screen shows:
 * a chat reads it for its composer's menu (lib/request-lanes.ts).
 */
export function skillListQueryOptions() {
  return queryOptions(
    afterFirstContent({
      queryKey: skillKeys.list(),
      queryFn: async ({ signal }): Promise<Skill[]> =>
        (
          await everyPage(async (cursor) => {
            const page = await listSkills(
              organizationId(),
              { limit: 100, ...(cursor === undefined ? {} : { cursor }) },
              { signal, fallback: "Couldn't load the skills." },
            );
            return { items: page.skills, nextCursor: page.nextCursor };
          })
        ).map(skillRecord),
    }),
  );
}
