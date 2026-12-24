import type { BotTemplateSkill } from "@openbot/shared/bot-templates";
import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import type {
  Skill as ApiSkill,
  SkillChange,
  SkillUpload,
} from "@/lib/api/generated/model";
import {
  deleteSkill,
  replaceSkill,
  updateSkill,
  uploadSkills,
} from "@/lib/api/generated/skills/skills";
import {
  idempotencyKey,
  idempotencyKeyFor,
  organizationId,
} from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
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

/** The whole skill, written under its slug (`replaceSkill`). */
function writeSkill(input: SkillInput): Promise<ApiSkill> {
  return replaceSkill(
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
     * The server refuses for reasons a form cannot check — a slug somebody else already owns is the
     * common one — and paraphrasing that would throw away the only part worth reading.
     */
    { fallback: "Couldn't save the skill." },
  );
}

/**
 * Write a new skill, or rewrite one whole: a skill made here, or one a Bot drafted that the person
 * reads in full and saves. Changing a skill the person already has is `changeSkillMutationOptions`.
 *
 * One write for both: the slug is the identity, so saving under an existing one replaces it. The
 * fallback names saving rather than creating for that reason.
 */
export function saveSkillMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: writeSkill,
    onSuccess: (skill) => putSkill(queryClient, skill.slug, skillRecord(skill)),
    // On both outcomes, as every plugin write (`invalidatePlugins`), and without holding the press.
    onSettled: () => inBackground(invalidateSkills(queryClient)),
  });
}

/**
 * Change a skill the person already has, sending only what they changed (`skillChange` in form.ts).
 *
 * A server that says `partialSkillChanges` keeps every field a change leaves out, and takes the tools
 * one at a time, so it gets the change as it is (`updateSkill`), the way every major API's partial
 * update takes one (Google AIP-134, Microsoft Graph, GitHub, Notion, Jira, Stripe). Only an older
 * server, which answers 405 to that, or one whose answer couldn't be read, gets the whole skill as the
 * form holds it (`replaceSkill`), as every save was sent before.
 */
export function changeSkillMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async ({
      change,
      whole,
    }: {
      /** Only what changed. */
      change: SkillChange;
      /** The whole skill as the form holds it, for a server without `updateSkill`. */
      whole: SkillInput;
    }): Promise<ApiSkill> => {
      const capabilities = await queryClient
        .ensureQueryData(deploymentCapabilitiesQueryOptions())
        .catch(() => undefined);
      if (capabilities?.partialSkillChanges !== true) return writeSkill(whole);
      return updateSkill(
        organizationId(),
        whole.slug,
        change,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't save the skill." },
      );
    },
    onSuccess: (skill) => putSkill(queryClient, skill.slug, skillRecord(skill)),
    onSettled: () => inBackground(invalidateSkills(queryClient)),
  });
}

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
  known: readonly Skill[],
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
  known: readonly Skill[],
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

/**
 * Whether the server refused a skill's save because its slug is somebody else's: a skill the person
 * can't see (another person's own, or one granted to a team they aren't in) still holds its slug.
 */
function slugHeldElsewhere(error: unknown): boolean {
  return (
    error instanceof ClientError &&
    error.status === 403 &&
    error.code === "PERMISSION_DENIED"
  );
}

/**
 * Offer a template's skills on a Bot just made from it, each through the ordinary writes: the skill
 * saved as the person's own (replaceSkill) and then granted to the Bot (replaceBotGrant), exactly as
 * a person would on the Skills page. A plain function, like `giveBotApp`, for the create flow to run
 * once the Bot exists.
 *
 * Each goes where {@link placeTemplateSkill} says, read against the skills as they are now. A save
 * the server refuses because the slug is held by a skill this person can't see moves on to the next
 * free slug. Each skill is tried on its own, so a refusal leaves the others and the Bot as they are,
 * and the answer says where each offered one went.
 */
export async function offerTemplateSkills(
  queryClient: QueryClient,
  agentId: string,
  skills: readonly BotTemplateSkill[],
): Promise<TemplateSkillPlace[]> {
  if (skills.length === 0) return [];
  // Read now, not from the cache: a slug taken since the list was drawn must not be written over.
  const known = await queryClient.fetchQuery({
    ...skillListQueryOptions(),
    staleTime: 0,
  });
  const taken = new Set<string>();
  const offered: TemplateSkillPlace[] = [];
  // One after another, so two of a template's skills never reach for the same free slug.
  for (const skill of skills) {
    try {
      const place = await saveTemplateSkill(known, skill, taken);
      if (!place) continue;
      await grantPlugin({ kind: "skill", ref: place.slug, agentId });
      offered.push(place);
    } catch {
      // Left off this Bot; the others go on. Its Skills page offers every skill the person has.
    }
  }
  inBackground(invalidateSkills(queryClient));
  return offered;
}

/** Save a template's skill where it goes, moving past slugs the server says are somebody else's. */
async function saveTemplateSkill(
  known: readonly Skill[],
  skill: BotTemplateSkill,
  taken: Set<string>,
): Promise<TemplateSkillPlace | undefined> {
  for (;;) {
    const place = placeTemplateSkill(known, skill, taken);
    if (!place) return undefined;
    taken.add(place.slug);
    if (place.reused) return place;
    try {
      await replaceSkill(
        organizationId(),
        place.slug,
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
      return place;
    } catch (error) {
      if (!slugHeldElsewhere(error)) throw error;
    }
  }
}

/** The largest file the server takes (`uploadSkills`): 30 MiB. */
export const SKILL_UPLOAD_LARGEST = 30 * 1024 * 1024;

/**
 * What the file picker offers: a zip of one skill folder or several (Claude's Download gives one),
 * Claude's `.skill` (the same zip under another name), or one SKILL.md on its own.
 */
export const SKILL_UPLOAD_ACCEPT = ".zip,.skill,.md";

/**
 * The type the server is told the bytes are, from the file's name. Not from `file.type`: a `.skill`
 * has none, and Windows calls a zip `application/x-zip-compressed`, which the API doesn't take.
 */
export function skillUploadType(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".md")) return "text/markdown";
  if (lower.endsWith(".zip") || lower.endsWith(".skill"))
    return "application/zip";
  return "application/octet-stream";
}

/**
 * Upload skills in the Agent Skills format: the file's bytes as they are, typed by its name. Each
 * skill in it becomes one of the person's own, or updates the one an earlier upload made.
 *
 * Refused here, before anything is sent, when the file is over the server's limit: the server would
 * refuse it too, after the whole file had gone out.
 */
export function uploadSkillsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (file: File): Promise<SkillUpload> => {
      if (file.size > SKILL_UPLOAD_LARGEST) throw new SkillUploadTooLarge();
      const type = skillUploadType(file.name);
      try {
        return await uploadSkills(
          organizationId(),
          new Blob([file], { type }),
          /*
           * One key for the file as it is: picked again (twice quickly, or in another tab) it is
           * answered as the first upload was; changed on disk since, it is another upload.
           */
          {
            "Idempotency-Key": idempotencyKeyFor(
              "skill-upload",
              file.name,
              file.size,
              file.lastModified,
            ),
          },
          {
            headers: { "Content-Type": type },
            fallback: "Couldn't upload the skill. Try again in a moment.",
          },
        );
      } catch (error) {
        // A proxy in front of OpenBot may refuse a large body with a page of its own and no sentence.
        if (error instanceof ClientError && error.status === 413)
          throw new SkillUploadTooLarge();
        throw error;
      }
    },
    // Whatever was saved shows in the list, a partial upload's too.
    onSettled: () => inBackground(invalidateSkills(queryClient)),
  });
}

/** An upload over {@link SKILL_UPLOAD_LARGEST}, said in a person's words. */
export class SkillUploadTooLarge extends Error {
  constructor() {
    super("That file is over 30 MB. Upload a smaller one.");
    this.name = "SkillUploadTooLarge";
  }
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
