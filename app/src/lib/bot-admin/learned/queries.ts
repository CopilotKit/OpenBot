import { queryOptions } from "@tanstack/react-query";
import {
  getBotLearned,
  getBotLearnedSkill,
} from "@/lib/api/generated/learning/learning";
import type {
  BotLearned,
  BotLearnedSkill,
  BotLearnedSkillSummary,
  BotLearnedSource,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { botAdminCall } from "@/lib/bot-admin/refused";

/**
 * What a Bot learned, as the `learned/` folder of its Instructions and skills in Bot admin.
 *
 * `global` is the Bot's own learned skills, listed only for whoever may change the Bot (the server
 * says so in `globalReadable`). `personal` is always the caller's own, used only with them: nobody is
 * ever given another person's, admins included. The browser draws what the server answers and never
 * works out who may see what.
 */
export type LearnedScope = "global" | "personal";
export type BotLearnedFolder = BotLearned;
export type LearnedSkillSummary = BotLearnedSkillSummary;
export type LearnedSkillDetail = BotLearnedSkill;
export type LearnedSource = BotLearnedSource;

export const botLearnedKeys = {
  all: ["bot-learned"] as const,
  bot: (botId: string) => ["bot-learned", botId] as const,
  list: (botId: string) => ["bot-learned", botId, "list"] as const,
  skill: (botId: string, scope: LearnedScope, skillName: string) =>
    ["bot-learned", botId, "skill", { scope, skillName }] as const,
};

/** Every skill the Bot learned that the caller may see, without the files' text. */
export function botLearnedQueryOptions(botId: string) {
  return queryOptions({
    queryKey: botLearnedKeys.list(botId),
    staleTime: 30_000,
    queryFn: ({ signal }): Promise<BotLearnedFolder> =>
      botAdminCall(() =>
        getBotLearned(organizationId(), botId, {
          signal,
          fallback: "Couldn't load what this Bot learned.",
        }),
      ),
  });
}

/** One learned skill with the text of each file, SKILL.md first, and where it came from. */
export function botLearnedSkillQueryOptions(
  botId: string,
  scope: LearnedScope,
  skillName: string,
) {
  return queryOptions({
    queryKey: botLearnedKeys.skill(botId, scope, skillName),
    staleTime: 30_000,
    queryFn: ({ signal }): Promise<LearnedSkillDetail> =>
      botAdminCall(() =>
        getBotLearnedSkill(organizationId(), botId, scope, skillName, {
          signal,
          fallback: "Couldn't load this learned skill.",
        }),
      ),
  });
}
