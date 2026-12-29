import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  joinSharedConversation,
  replaceBotSharingPrincipal,
  setConversationAudience,
  updateBotSharing,
} from "@/lib/api/generated/bot-sharing/bot-sharing";
import type {
  BotSharingChange,
  BotSharingPrincipalChange,
  ConversationAudience,
  JoinedSharedConversation,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { type AgentChannel, channelKeys } from "@/lib/channels/queries";
import { inBackground } from "@/lib/in-background";
import {
  type BotSharingState,
  botSharingKeys,
  noteBotAdminOff,
} from "./queries";

const FALLBACK = "Couldn't change this Bot's sharing. Try again in a moment.";

/** A fresh key for each write a person asks for. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/**
 * What a change to a Bot's sharing may carry: the API's `BotSharingChange`. `defaultLearning` is the
 * Bot-wide Teachers and Beneficiaries choice (true: everyone with access).
 */
export type BotSharingInput = BotSharingChange;

/** The server's answer in the cache, and the conversations the Bot shares read again behind it. */
function putSharing(queryClient: QueryClient, sharing: BotSharingState) {
  queryClient.setQueryData(botSharingKeys.detail(sharing.botId), sharing);
  inBackground(
    queryClient.invalidateQueries({
      queryKey: botSharingKeys.sharedConversations(sharing.botId),
    }),
  );
}

/** Turn Share conversations or Share learning on or off, or change the Bot-wide level. */
export function updateBotSharingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async ({
      botId,
      change,
    }: {
      botId: string;
      change: BotSharingInput;
    }): Promise<BotSharingState> =>
      updateBotSharing(organizationId(), botId, change, once(), {
        fallback: FALLBACK,
      }),
    onSuccess: (sharing) => putSharing(queryClient, sharing),
    onError: (error) => noteBotAdminOff(queryClient, error),
  });
}

/** One person's or team's conversation level, or their Teaches and Benefits. */
export function setBotSharingPrincipalMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async ({
      botId,
      principal,
      change,
    }: {
      botId: string;
      principal: { type: "user" | "team"; id: string };
      change: BotSharingPrincipalChange;
    }): Promise<BotSharingState> =>
      replaceBotSharingPrincipal(
        organizationId(),
        botId,
        principal.type,
        principal.id,
        change,
        once(),
        { fallback: FALLBACK },
      ),
    onSuccess: (sharing) => putSharing(queryClient, sharing),
    onError: (error) => noteBotAdminOff(queryClient, error),
  });
}

/**
 * Join a conversation a Bot shares with the person, at their level. The conversation lists and the
 * Bot's shared list are read again behind the screen; the caller opens the conversation.
 */
export function joinSharedConversationMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (
      conversationId: string,
    ): Promise<JoinedSharedConversation> =>
      joinSharedConversation(organizationId(), conversationId, once(), {
        fallback: "Couldn't join that conversation. Try again in a moment.",
      }),
    onSuccess: () =>
      inBackground(
        queryClient.invalidateQueries({ queryKey: botSharingKeys.all }),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      ),
    onError: (error) => noteBotAdminOff(queryClient, error),
  });
}

/**
 * Keep a shared conversation private, or share it again with its Bots' audience. Only its starter
 * may. The conversation's own read takes the server's answer at once.
 */
export function setConversationAudienceMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async ({
      conversationId,
      private: keepPrivate,
    }: {
      conversationId: string;
      private: boolean;
    }): Promise<ConversationAudience> =>
      setConversationAudience(
        organizationId(),
        conversationId,
        { private: keepPrivate },
        once(),
        {
          fallback: keepPrivate
            ? "Couldn't keep this conversation private. Try again in a moment."
            : "Couldn't share this conversation. Try again in a moment.",
        },
      ),
    onSuccess: (audience, { conversationId }) => {
      queryClient.setQueryData<AgentChannel>(
        channelKeys.detail(conversationId),
        (now) => now && { ...now, audience },
      );
      inBackground(
        queryClient.invalidateQueries({ queryKey: botSharingKeys.all }),
      );
    },
    onError: (error) => noteBotAdminOff(queryClient, error),
  });
}
