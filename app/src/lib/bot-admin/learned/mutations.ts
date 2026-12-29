import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import * as learningApi from "@/lib/api/generated/learning/learning";
import type { EditBotLearnedSkillRequestFilesItem } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { refreshedIfBotAdminOff } from "@/lib/bot-admin/refused";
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
    onError: (error) => {
      refreshedIfBotAdminOff(error);
    },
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
    onError: (error) => {
      refreshedIfBotAdminOff(error);
    },
    onSuccess: (_answer, ref) => {
      queryClient.removeQueries({
        queryKey: botLearnedKeys.skill(ref.botId, ref.scope, ref.skillName),
      });
      invalidateLearned(queryClient, ref.botId);
    },
  });
}

/**
 * Move a Bot's learned skill to determined/ (moveBotLearnedSkill): it becomes a skill people wrote,
 * only this Bot has it, and it leaves learned/, both at once. Only a global skill moves; a person's own
 * learned skills stay theirs. When determined/ already has that name the server refuses with 409
 * `DETERMINED_SKILL_EXISTS`, and its message is what the person reads.
 */
export function moveBotLearnedSkillMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (ref: LearnedSkillRef & { scope: "global" }): Promise<void> =>
      learningApi.moveBotLearnedSkill(
        organizationId(),
        ref.botId,
        ref.skillName,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't move this skill to determined/. Try again." },
      ),
    onError: (error) => {
      refreshedIfBotAdminOff(error);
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
