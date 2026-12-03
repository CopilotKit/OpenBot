import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { agentKeys } from "@/lib/agents/queries";
import {
  pauseBot,
  resetBot,
  resumeBot,
  stopBotHandoff,
} from "@/lib/api/generated/bots/bots";
import { cancelFollowUp } from "@/lib/api/generated/follow-ups/follow-ups";
import type { AppAccessRequestRoute } from "@/lib/api/generated/model";
import {
  updateBotNotificationSettings,
  updateNotificationSettings,
} from "@/lib/api/generated/notification-settings/notification-settings";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { channelKeys } from "@/lib/channels/queries";
import {
  type BotLifecycle,
  type BotNotify,
  botLifecycleKeys,
  type ResetPlan,
  type UpdateKind,
  type UpdateTransport,
} from "./queries";

const FALLBACK = "Bot operation failed";

/** A fresh key for each write a person asks for, as `once` in lib/agents/mutations.ts. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/** Everything here moves badges, Activity and state together, so all of it is refetched. */
function invalidateLifecycle(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: botLifecycleKeys.all });
}

export function setBotPausedMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      agentId: string;
      paused: boolean;
    }): Promise<BotLifecycle> =>
      variables.paused
        ? (
            await pauseBot(organizationId(), variables.agentId, once(), {
              fallback: FALLBACK,
            })
          ).lifecycle
        : resumeBot(organizationId(), variables.agentId, once(), {
            fallback: FALLBACK,
          }),
    onSuccess: () => invalidateLifecycle(queryClient),
  });
}

/** How much one Bot may reach the person: their own setting for that Bot, through the API. */
export function setBotNotifyMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: { agentId: string; notify: BotNotify }) =>
      updateBotNotificationSettings(
        organizationId(),
        "me",
        variables.agentId,
        { notify: variables.notify },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSuccess: () => invalidateLifecycle(queryClient),
  });
}

export function resetBotMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (agentId: string): Promise<ResetPlan> =>
      (
        await resetBot(
          organizationId(),
          agentId,
          { validateOnly: false },
          once(),
          {
            fallback: "Could not reset this Bot",
          },
        )
      ).deleted,
    onSuccess: async () => {
      await invalidateLifecycle(queryClient);
      // Conversations were deleted; the roster has to drop them, and the Bots panel's order, which
      // reads each Bot's `lastConversationAt` from the Bots list, has to forget them too.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
        queryClient.invalidateQueries({ queryKey: agentKeys.lists() }),
      ]);
    },
  });
}

export function stopHandoffMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { agentId: string; id: string }) => {
      await stopBotHandoff(
        organizationId(),
        variables.agentId,
        { handoffId: variables.id },
        once(),
        { fallback: "Could not stop the delegated task" },
      );
    },
    onSuccess: () => invalidateLifecycle(queryClient),
  });
}

export function cancelFollowUpMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { agentId: string; id: string }) => {
      await cancelFollowUp(
        organizationId(),
        variables.agentId,
        variables.id,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Could not cancel the follow-up" },
      );
    },
    onSuccess: () => invalidateLifecycle(queryClient),
  });
}

export function setUpdateRoutingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      kind: UpdateKind;
      transports: UpdateTransport[] | "all";
    }) => {
      // One kind at a time, so a change on one device keeps the kinds another changed.
      await updateNotificationSettings(
        organizationId(),
        "me",
        { routing: { [variables.kind]: variables.transports } },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Could not save where updates go" },
      );
    },
    onSuccess: () => invalidateLifecycle(queryClient),
  });
}

/**
 * Where an admin hears that someone asked for access to an app: `all`, or only the ways listed. Only
 * this one route is sent, so a change made to another kind on another device is kept.
 */
export function setAppAccessRequestRouteMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (route: AppAccessRequestRoute) => {
      await updateNotificationSettings(
        organizationId(),
        "me",
        { routing: { appAccessRequest: route } },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Could not save where you hear about app requests" },
      );
    },
    onSuccess: () => invalidateLifecycle(queryClient),
  });
}
