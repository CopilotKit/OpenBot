import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { replaceModelChoice } from "@/lib/api/generated/models/models";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { inBackground } from "@/lib/in-background";
import {
  type ConversationModel,
  type ConversationModelInput,
  modelCatalogueQueryOptions,
  modelKeys,
} from "./queries";

const FALLBACK = "Couldn't save the model. Try again.";
/** The server's refusal of a model the conversation's Bot doesn't allow (Bot Admin). */
const BOT_MODEL_NOT_ALLOWED = "BOT_MODEL_NOT_ALLOWED";

/**
 * Save the model and thinking effort one conversation runs on, or forget either with null. The
 * server refuses a model it does not offer, an effort the model does not accept, and any pick while
 * an admin has picking off.
 *
 * A plain function as well as the factory below, because starting a conversation saves its pick as
 * one step inside a larger write (`lib/channels/start.ts`), where no hook can run.
 */
export async function saveConversationModel(
  channelId: string,
  pick: ConversationModelInput,
  signal?: AbortSignal,
): Promise<ConversationModel> {
  return replaceModelChoice(
    organizationId(),
    "me",
    channelId,
    pick,
    { "Idempotency-Key": idempotencyKey() },
    { signal, fallback: FALLBACK },
  );
}

/**
 * The picker shows the pick while it is saved (`save.variables`). The answer is what the
 * conversation now runs on, so it goes into the cache when the server gives it, and the picker keeps
 * the pick with no read in between; the read runs again behind the screen, refused or not.
 */
export function setConversationModelMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      channelId: string;
      pick: ConversationModelInput;
    }) => saveConversationModel(variables.channelId, variables.pick),
    onSuccess: (saved, variables) =>
      queryClient.setQueryData<ConversationModel>(
        modelKeys.conversation(variables.channelId),
        saved,
      ),
    onSettled: (_data, error, variables) => {
      inBackground(
        queryClient.invalidateQueries({
          queryKey: modelKeys.conversation(variables.channelId),
        }),
      );
      // The conversation's Bot doesn't allow that model (Bot Admin): its list changed since this
      // picker read it, so read it again and the picker stops offering the model.
      if (error instanceof ClientError && error.code === BOT_MODEL_NOT_ALLOWED)
        inBackground(
          queryClient.invalidateQueries({
            queryKey: modelCatalogueQueryOptions({
              conversationId: variables.channelId,
            }).queryKey,
          }),
        );
    },
  });
}
