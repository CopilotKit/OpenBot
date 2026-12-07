import type { BotTemplateSkill } from "@openbot/shared/bot-templates";
import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import type { Skill as ApiSkill } from "@/lib/api/generated/model";
import { deleteSkill, replaceSkill } from "@/lib/api/generated/skills/skills";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { grantPlugin } from "@/lib/plugins/mutations";
import { pluginKeys } from "@/lib/plugins/queries";
import {
  type Skill,
  skillKeys,
  skillListQueryOptions,
  skillRecord,
} from "./queries";

/** A skill as the API takes it, under its slug. */
export type SkillInput = {
  slug: string;
  title: string;
  summary?: string;
  instructions: string;
  /** Make a new skill the organization's. Only an admin may; rewriting one keeps whose it is. */
  global?: boolean;
  /**
   * The tools this skill says it needs, as `<appId>/<toolName>` refs.
   *
   * Sent on every save, including empty, because a save replaces the set rather than merging into
   * it: an empty list is how a skill stops asking for anything.
   */
  tools: string[];
};

/**
 * Skills, and what a Bot offers: a skill's Bots are read from it, and a deleted skill leaves every
 * Bot that offered it. Both live under the plugins root.
 */
function invalidateSkills(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: pluginKeys.all });
}

/**
 * The list of skills with one skill as the server just answered it, or without it (`null` for the
 * slug's), so the list or the skill's page a save leads to draws it at once. Every screen reads a
 * skill from this list.
 */
function putSkill(queryClient: QueryClient, slug: string, skill: Skill | null) {
  queryClient.setQueryData<Skill[]>(skillKeys.list(), (list) => {
    if (!list) return list;
    const others = list.filter((each) => each.slug !== slug);
    // In the list's own order, by title and then slug, so the row doesn't move when it is read again.
    return skill
      ? [...others, skill].sort(
          (a, b) =>
            a.title.localeCompare(b.title) || a.slug.localeCompare(b.slug),
        )
      : others;
  });
}

/**
 * Write a skill, or rewrite one.
 *
 * One write for both: the slug is the identity, so saving under an existing one replaces it. The
 * fallback names saving rather than creating for that reason.
 */
export function saveSkillMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (input: SkillInput): Promise<ApiSkill> =>
      replaceSkill(
        organizationId(),
        input.slug,
        {
          title: input.title,
          summary: input.summary ?? "",
          instructions: input.instructions,
          tools: input.tools,
          forEveryone: input.global === true,
        },
        { "Idempotency-Key": idempotencyKey() },
        /*
         * The server refuses for reasons a form cannot check — a slug somebody else already owns is
         * the common one — and paraphrasing that would throw away the only part worth reading.
         */
        { fallback: "Couldn't save the skill." },
      ),
    onSuccess: (skill) => putSkill(queryClient, skill.slug, skillRecord(skill)),
    // On both outcomes, as every plugin write (`invalidatePlugins`), and without holding the press.
    onSettled: () => inBackground(invalidateSkills(queryClient)),
  });
}

/**
 * Offer a template's skills on a Bot just made from it, each through the ordinary writes: the skill
 * saved as the person's own (replaceSkill) and then granted to the Bot (replaceBotGrant), exactly as
 * a person would on the Skills page. A plain function, like `giveBotApp`, for the create flow to run
 * once the Bot exists.
 *
 * A skill already there under the same slug is never rewritten: it may be one the person changed
 * since, or somebody else's. One the person may put on their Bots is offered as it is; one they may
 * not is left out. Each skill is tried on its own, so a refusal leaves the others and the Bot as
 * they are, and the answer says which were offered.
 */
export async function offerTemplateSkills(
  queryClient: QueryClient,
  agentId: string,
  skills: readonly BotTemplateSkill[],
): Promise<string[]> {
  if (skills.length === 0) return [];
  const known = await queryClient.fetchQuery(skillListQueryOptions());
  const offered = await Promise.allSettled(
    skills.map(async (skill) => {
      const there = known.find((each) => each.slug === skill.slug);
      if (there && !there.usableOnYourBots) return null;
      if (!there) {
        await replaceSkill(
          organizationId(),
          skill.slug,
          {
            title: skill.title,
            summary: skill.summary,
            instructions: skill.instructions,
            tools: [],
            forEveryone: false,
          },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: "Couldn't save the skill." },
        );
      }
      await grantPlugin({ kind: "skill", ref: skill.slug, agentId });
      return skill.slug;
    }),
  );
  inBackground(invalidateSkills(queryClient));
  return offered.flatMap((result) =>
    result.status === "fulfilled" && result.value ? [result.value] : [],
  );
}

export function removeSkillMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (slug: string) => {
      await deleteSkill(
        organizationId(),
        slug,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't delete the skill." },
      );
    },
    onSuccess: (_done, slug) => putSkill(queryClient, slug, null),
    onSettled: () => inBackground(invalidateSkills(queryClient)),
  });
}
