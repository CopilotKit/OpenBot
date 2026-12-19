import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  createBotSkill,
  deleteBotSkillFile,
  replaceBotInstructions,
  replaceBotSkillFile,
} from "@/lib/api/generated/bot-instructions-and-skills/bot-instructions-and-skills";
import type { BotSkillInput } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { whileBotAdmin } from "@/lib/bot-admin/when-off";
import { inBackground } from "@/lib/in-background";
import {
  type BotDeterminedFolder,
  type BotDeterminedSkillFolder,
  type BotInstructions,
  botDeterminedKeys,
} from "./queries";

const FALLBACK = "Couldn't save this Bot's instructions and skills.";

/** The folder in the cache, changed by `change`, where there is one. */
function putFolder(
  queryClient: QueryClient,
  botId: string,
  change: (folder: BotDeterminedFolder) => BotDeterminedFolder,
) {
  queryClient.setQueryData<BotDeterminedFolder>(
    botDeterminedKeys.folder(botId),
    (folder) => (folder ? change(folder) : folder),
  );
}

/**
 * A skill as the server now answers it, in place of the one it was. An edit to a skill another Bot
 * also offers comes back as this Bot's own copy, under a slug of its own: `was` is the slug it had.
 */
function putSkill(
  queryClient: QueryClient,
  botId: string,
  was: string | null,
  skill: BotDeterminedSkillFolder,
) {
  putFolder(queryClient, botId, (folder) => {
    const at = folder.skills.findIndex(
      ({ slug }) => slug === (was ?? skill.slug),
    );
    const skills = [...folder.skills];
    if (at === -1) skills.push(skill);
    else skills[at] = skill;
    return { ...folder, skills };
  });
}

/** Everything known of a Bot's determined/ folder, read again without holding the press. */
function invalidate(queryClient: QueryClient, botId: string) {
  inBackground(
    queryClient.invalidateQueries({ queryKey: botDeterminedKeys.all(botId) }),
  );
}

export function replaceBotInstructionsMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async ({
      botId,
      text,
    }: {
      botId: string;
      text: string;
    }): Promise<BotInstructions> =>
      whileBotAdmin(() =>
        replaceBotInstructions(
          organizationId(),
          botId,
          { text },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: FALLBACK },
        ),
      ),
    onSuccess: (instructions, { botId }) => {
      putFolder(queryClient, botId, (folder) => ({ ...folder, instructions }));
      invalidate(queryClient, botId);
    },
  });
}

export function replaceBotSkillFileMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async ({
      botId,
      slug,
      path,
      text,
    }: {
      botId: string;
      slug: string;
      path: string;
      text: string;
    }): Promise<BotDeterminedSkillFolder> =>
      whileBotAdmin(() =>
        replaceBotSkillFile(
          organizationId(),
          botId,
          slug,
          { text },
          { path },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: FALLBACK },
        ),
      ),
    onSuccess: (skill, { botId, slug }) => {
      putSkill(queryClient, botId, slug, skill);
      invalidate(queryClient, botId);
    },
  });
}

export function deleteBotSkillFileMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async ({
      botId,
      slug,
      path,
    }: {
      botId: string;
      slug: string;
      path: string;
    }): Promise<BotDeterminedSkillFolder> =>
      whileBotAdmin(() =>
        deleteBotSkillFile(
          organizationId(),
          botId,
          slug,
          { path },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: FALLBACK },
        ),
      ),
    onSuccess: (skill, { botId, slug }) => {
      putSkill(queryClient, botId, slug, skill);
      invalidate(queryClient, botId);
    },
  });
}

export function createBotSkillMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async ({
      botId,
      input,
    }: {
      botId: string;
      input: BotSkillInput;
    }): Promise<BotDeterminedSkillFolder> =>
      whileBotAdmin(() =>
        createBotSkill(
          organizationId(),
          botId,
          input,
          { "Idempotency-Key": idempotencyKey() },
          { fallback: "Couldn't add this skill." },
        ),
      ),
    onSuccess: (skill, { botId }) => {
      putSkill(queryClient, botId, null, skill);
      invalidate(queryClient, botId);
    },
  });
}
