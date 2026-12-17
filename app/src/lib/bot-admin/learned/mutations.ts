import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import * as learningApi from "@/lib/api/generated/learning/learning";
import type { EditBotLearnedSkillRequestFilesItem } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import {
  botLearnedKeys,
  type LearnedScope,
  type LearnedSkillDetail,
} from "./queries";

/** What an edit of a learned skill sends: the files it replaces, each by its path in the skill. */
export type LearnedSkillEdit = {
  botId: string;
  scope: LearnedScope;
  skillName: string;
  files: EditBotLearnedSkillRequestFilesItem[];
};

/** Which learned skill a forget or a move is about. */
export type LearnedSkillRef = {
  botId: string;
  scope: LearnedScope;
  skillName: string;
};

/*
 * The root slice 5's determined/ folder keys its reads under (`botDeterminedKeys.all(botId)` in
 * lib/bot-determined/queries.ts). Named here until that file is on main; a move adds a skill there.
 */
const determinedKey = (botId: string) => ["bot-determined", botId] as const;

function invalidateLearned(queryClient: QueryClient, botId: string) {
  inBackground(
    queryClient.invalidateQueries({ queryKey: botLearnedKeys.bot(botId) }),
  );
}

/**
 * Edit a learned skill's text files. The server keeps the edit and the Bot gets the edited files from
 * its next conversation on. Its answer is the skill as it now reaches the Bot, which goes straight into
 * the cache so the file shows what was saved.
 */
export function editBotLearnedSkillMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (edit: LearnedSkillEdit): Promise<LearnedSkillDetail> =>
      learningApi.editBotLearnedSkill(
        organizationId(),
        edit.botId,
        edit.scope,
        edit.skillName,
        { files: edit.files },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't save this learned skill. Try again." },
      ),
    onSuccess: (skill, edit) => {
      queryClient.setQueryData(
        botLearnedKeys.skill(edit.botId, edit.scope, edit.skillName),
        skill,
      );
      invalidateLearned(queryClient, edit.botId);
    },
  });
}

/**
 * Forget a learned skill: the Bot stops getting it from its next conversation on, and it leaves
 * learned/. Learning publishing it again under the same name doesn't bring it back.
 */
export function forgetBotLearnedSkillMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (ref: LearnedSkillRef): Promise<void> =>
      learningApi.forgetBotLearnedSkill(
        organizationId(),
        ref.botId,
        ref.scope,
        ref.skillName,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't forget this learned skill. Try again." },
      ),
    onSuccess: (_answer, ref) => {
      queryClient.removeQueries({
        queryKey: botLearnedKeys.skill(ref.botId, ref.scope, ref.skillName),
      });
      invalidateLearned(queryClient, ref.botId);
    },
  });
}

/*
 * MOVE TO DETERMINED/ IS A LATER SPEC AND SERVER PAIR (moveBotLearnedSkill, POST
 * .../learned/global/{skillName}/move-to-determined, answering 204): it needs slice 5's
 * writeDeterminedSkill on the server first. The button is drawn only once the generated client has
 * the operation, which it has only once the spec that names it is merged, and the server half lands
 * with that spec. Until then nothing offers it and nothing calls an address the server doesn't serve.
 */
type MoveBotLearnedSkill = (
  organization: string,
  botId: string,
  skillName: string,
  headers: { "Idempotency-Key": string },
  options?: { fallback?: string },
) => Promise<void>;

function moveOperation(): MoveBotLearnedSkill | undefined {
  const api: Record<string, unknown> = learningApi;
  const operation = api.moveBotLearnedSkill;
  return typeof operation === "function"
    ? (operation as MoveBotLearnedSkill)
    : undefined;
}

/** Whether this app can move a learned skill to determined/: only once its operation is in the spec. */
export function offersMoveToDetermined(): boolean {
  return moveOperation() !== undefined;
}

/**
 * Move a Bot's learned skill to determined/: it becomes a skill the Bot's admins wrote, for everyone,
 * and leaves learned/. Only a global skill moves; a person's own learned skills stay theirs.
 */
export function moveBotLearnedSkillMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (ref: LearnedSkillRef): Promise<void> => {
      const move = moveOperation();
      if (!move || ref.scope !== "global")
        throw new Error("This skill can't be moved to determined/.");
      await move(
        organizationId(),
        ref.botId,
        ref.skillName,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't move this skill to determined/. Try again." },
      );
    },
    onSuccess: (_answer, ref) => {
      queryClient.removeQueries({
        queryKey: botLearnedKeys.skill(ref.botId, ref.scope, ref.skillName),
      });
      invalidateLearned(queryClient, ref.botId);
      inBackground(
        queryClient.invalidateQueries({ queryKey: determinedKey(ref.botId) }),
      );
    },
  });
}
