import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { agentKeys } from "@/lib/agents/queries";
import {
  deleteBotAccessGrant,
  putBotAccessGrant,
  transferBotOwnership,
} from "@/lib/api/generated/bot-access/bot-access";
import type { BotAccess } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { botAccessKeys } from "./queries";

/** A person or a team a Bot is shared with. */
export type BotPrincipal = { type: "user" | "team"; id: string };

/** The role a person or team has on a Bot: User or Bot admin. The owner is never a grant. */
export type BotGrantRole = "user" | "bot_admin";

const once = () => ({ "Idempotency-Key": idempotencyKey() });

const FALLBACK = "Couldn't change who this Bot is shared with.";

/**
 * The server's answer where the Sharing tab reads it, then everything that may follow from it read
 * again in the background: each person's check, and the Bot itself (what the reader may do with it).
 */
function settle(queryClient: QueryClient, botId: string, access: BotAccess) {
  queryClient.setQueryData(botAccessKeys.detail(botId), access);
  inBackground(
    queryClient.invalidateQueries({ queryKey: ["bot-access", "check", botId] }),
  );
  inBackground(queryClient.invalidateQueries({ queryKey: agentKeys.all }));
}

/** Share a Bot with a person or team, or change their role (putBotAccessGrant). */
export function putBotAccessGrantMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      botId: string;
      principal: BotPrincipal;
      role: BotGrantRole;
    }): Promise<BotAccess> =>
      putBotAccessGrant(
        organizationId(),
        variables.botId,
        variables.principal.type,
        variables.principal.id,
        { role: variables.role },
        once(),
        { fallback: FALLBACK },
      ),
    onSuccess: (access, variables) =>
      settle(queryClient, variables.botId, access),
  });
}

/** Stop sharing a Bot with a person or team (deleteBotAccessGrant). */
export function deleteBotAccessGrantMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      botId: string;
      principal: BotPrincipal;
    }): Promise<BotAccess> =>
      deleteBotAccessGrant(
        organizationId(),
        variables.botId,
        variables.principal.type,
        variables.principal.id,
        once(),
        { fallback: FALLBACK },
      ),
    onSuccess: (access, variables) =>
      settle(queryClient, variables.botId, access),
  });
}

/** Give a Bot to a new owner; the old owner stays on as a Bot admin (transferBotOwnership). */
export function transferBotOwnershipMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      botId: string;
      userId: string;
    }): Promise<BotAccess> =>
      transferBotOwnership(
        organizationId(),
        variables.botId,
        { userId: variables.userId },
        once(),
        { fallback: "Couldn't give this Bot a new owner." },
      ),
    onSuccess: (access, variables) =>
      settle(queryClient, variables.botId, access),
  });
}
