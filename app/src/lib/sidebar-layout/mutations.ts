import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { agentKeys } from "@/lib/agents/queries";
import type {
  BotOrder,
  CreateBotGroupRequest,
  PlaceBotInOrderRequest,
  PlacePinnedConversationRequest,
  UpdateBotGroupRequest,
} from "@/lib/api/generated/model";
import {
  createBotGroup,
  deleteBotGroup,
  placeBotInOrder,
  placePinnedConversation,
  updateBotGroup,
} from "@/lib/api/generated/personal-order/personal-order";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { patchRows } from "@/lib/channels/row-lists";
import { channelKeys } from "@/lib/channels/queries";
import { inBackground } from "@/lib/in-background";
import { botOrderKeys } from "./queries";
import { applyGroupMove, applyPlace } from "./rail-order";

/**
 * Changes to the person's own sidebar order. Each is shown at once from the press (the cache is
 * written before the request, TanStack's optimistic update), so a drop never waits on the network
 * and lands where it was let go; the server's answer, the whole order, then replaces it, and a
 * refusal puts back what was there.
 */

const once = () => ({ "Idempotency-Key": idempotencyKey() });

function optimistic(
  queryClient: QueryClient,
  next: (order: BotOrder) => BotOrder,
) {
  const key = botOrderKeys.mine();
  const before = queryClient.getQueryData<BotOrder>(key);
  if (before) queryClient.setQueryData(key, next(before));
  return { before };
}

function rollback(
  queryClient: QueryClient,
  context: { before?: BotOrder } | undefined,
) {
  if (context?.before)
    queryClient.setQueryData(botOrderKeys.mine(), context.before);
}

const answered = (queryClient: QueryClient, order: BotOrder) => {
  queryClient.setQueryData(botOrderKeys.mine(), order);
};

/** Move a Bot: beside another Bot or group, into or out of a group, pinning or unpinning it. */
export function placeBotMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      botId: string;
      request: PlaceBotInOrderRequest;
    }): Promise<BotOrder> =>
      placeBotInOrder(
        organizationId(),
        variables.botId,
        variables.request,
        once(),
        {
          fallback: "Couldn't move this Bot.",
        },
      ),
    onMutate: ({ botId, request }) =>
      optimistic(queryClient, (order) => applyPlace(order, botId, request)),
    onError: (_error, _variables, context) => rollback(queryClient, context),
    onSuccess: (order) => {
      answered(queryClient, order);
      // A move can pin or unpin the Bot, which other lists of Bots show.
      inBackground(queryClient.invalidateQueries({ queryKey: agentKeys.all }));
    },
  });
}

/** Make a group of Bots, where the first Bot named stood unless told otherwise. */
export function createBotGroupMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (request: CreateBotGroupRequest) =>
      createBotGroup(organizationId(), request, once(), {
        fallback: "Couldn't make this group.",
      }),
    onSuccess: ({ order }) => answered(queryClient, order),
  });
}

/** Rename, fold or move a group. */
export function updateBotGroupMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      groupId: string;
      request: UpdateBotGroupRequest;
    }) =>
      updateBotGroup(
        organizationId(),
        variables.groupId,
        variables.request,
        once(),
        {
          fallback: "Couldn't change this group.",
        },
      ),
    onMutate: ({ groupId, request }) =>
      optimistic(queryClient, (order) =>
        applyGroupMove(order, groupId, request),
      ),
    onError: (_error, _variables, context) => rollback(queryClient, context),
    onSuccess: ({ order }) => answered(queryClient, order),
  });
}

/** Remove a group: its Bots go back where it stood. */
export function deleteBotGroupMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (groupId: string): Promise<BotOrder> =>
      deleteBotGroup(organizationId(), groupId, once(), {
        fallback: "Couldn't remove this group.",
      }),
    onSuccess: (order) => answered(queryClient, order),
  });
}

/**
 * Move a pinned subthread among the person's pins. The list draws the new order from this write's
 * variables while it is pending (TanStack's optimistic update through the UI), and every row takes
 * its new `pinRank` from the answer.
 */
export function movePinMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      channelId: string;
      request: PlacePinnedConversationRequest;
      /** The shown pins in their new order, for the list to draw while this is pending. */
      shown: readonly string[];
    }) =>
      placePinnedConversation(
        organizationId(),
        variables.channelId,
        variables.request,
        once(),
        { fallback: "Couldn't move this pin." },
      ),
    onSuccess: ({ pins }) => {
      for (const pin of pins)
        patchRows(queryClient, pin.conversationId, { pinRank: pin.pinRank });
      inBackground(
        queryClient.invalidateQueries({ queryKey: channelKeys.byBots() }),
      );
    },
  });
}
