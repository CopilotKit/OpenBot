import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { agentKeys } from "@/lib/agents/queries";
import {
  pauseBot,
  resetBot,
  resumeBot,
  stopBotHandoff,
} from "@/lib/api/generated/bots/bots";
import { cancelFollowUp } from "@/lib/api/generated/follow-ups/follow-ups";
import type {
  AppAccessRequestRoute,
  NotificationSettings,
} from "@/lib/api/generated/model";
import {
  updateBotNotificationSettings,
  updateNotificationSettings,
} from "@/lib/api/generated/notification-settings/notification-settings";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { channelKeys } from "@/lib/channels/queries";
import { inBackground } from "@/lib/in-background";
import { optimistically } from "@/lib/optimistic";
import { optimisticallyAcross } from "@/lib/optimistic-lists";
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

/** The writes to one Bot's own switches, so the refetch after them waits for the last. */
export const botLifecycleWriteKey = [...botLifecycleKeys.all, "write"] as const;

/**
 * One Bot's switch or select, drawn in its new place from the frame it is pressed in: the Bot's
 * lifecycle read says the pressed value, the control waits, disabled, while the server decides, a
 * refusal puts the old value back, and everything the lifecycle moves (badges, Activity) is read
 * again behind the screen once the last write is settled.
 */
const lifecycleWrite = <Variables extends { agentId: string }>(
  queryClient: QueryClient,
  apply: (lifecycle: BotLifecycle, variables: Variables) => BotLifecycle,
) =>
  optimisticallyAcross<Variables>(queryClient, {
    mutationKey: botLifecycleWriteKey,
    queryKey: ({ agentId }) => botLifecycleKeys.lifecycle(agentId),
    apply: (data, variables) => apply(data as BotLifecycle, variables),
    refresh: () => [botLifecycleKeys.all],
  });

/** Pause a Bot, or set it working again: its Active switch, its banner's Resume. */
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
    ...lifecycleWrite(queryClient, (lifecycle, { paused }) => ({
      ...lifecycle,
      paused,
    })),
    // What the server answers is the Bot's lifecycle as it now stands.
    onSuccess: (lifecycle, { agentId }) =>
      queryClient.setQueryData(botLifecycleKeys.lifecycle(agentId), lifecycle),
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
    ...lifecycleWrite(queryClient, (lifecycle, { notify }) => ({
      ...lifecycle,
      notify,
    })),
  });
}

/**
 * Delete what a Bot has with the person and start it fresh. Done when the server answers, which
 * says what it deleted, and the dialog says so then; what the reset moved (the Bot's lifecycle, the
 * conversations it deleted, the Bots panel's order, which reads each Bot's `lastConversationAt`) is
 * read again behind the screen.
 */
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
    onSuccess: () =>
      inBackground(
        invalidateLifecycle(queryClient),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
        queryClient.invalidateQueries({ queryKey: agentKeys.lists() }),
      ),
  });
}

/**
 * What stopping a hand-off or cancelling a follow-up moved: the Bot's Activity, whose row is drawn
 * from what the server now says about it, read again before the button lets go (the answer names no
 * new state, and the button going back to Stop over a row still running would say nothing happened);
 * the rest of the lifecycle behind the screen.
 */
async function settledActivity(queryClient: QueryClient, agentId: string) {
  const activity = botLifecycleKeys.activity(agentId);
  inBackground(
    queryClient.invalidateQueries({
      queryKey: botLifecycleKeys.all,
      predicate: (query) =>
        JSON.stringify(query.queryKey.slice(0, activity.length)) !==
        JSON.stringify(activity),
    }),
  );
  await queryClient.invalidateQueries({ queryKey: activity });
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
    onSuccess: (_done, { agentId }) => settledActivity(queryClient, agentId),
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
    onSuccess: (_done, { agentId }) => settledActivity(queryClient, agentId),
  });
}

/**
 * A switch of where the person's updates go, drawn in its new place from the frame it is pressed in,
 * and the settings as the server answers them put in once it has: one read holds every kind's
 * routing and the requests for apps (`notificationSettingsQuery`).
 */
const routingWrite = <Variables>(
  queryClient: QueryClient,
  apply: (
    settings: NotificationSettings,
    variables: Variables,
  ) => NotificationSettings,
) => ({
  ...optimistically<Variables, NotificationSettings>(queryClient, {
    mutationKey: [...botLifecycleKeys.routing, "write"],
    queryKey: botLifecycleKeys.routing,
    apply,
  }),
  onSuccess: (settings: NotificationSettings) =>
    queryClient.setQueryData(botLifecycleKeys.routing, settings),
});

export function setUpdateRoutingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      kind: UpdateKind;
      transports: UpdateTransport[] | "all";
    }): Promise<NotificationSettings> =>
      // One kind at a time, so a change on one device keeps the kinds another changed.
      updateNotificationSettings(
        organizationId(),
        "me",
        { routing: { [variables.kind]: variables.transports } },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Could not save where updates go" },
      ),
    ...routingWrite(
      queryClient,
      (
        settings,
        {
          kind,
          transports,
        }: { kind: UpdateKind; transports: UpdateTransport[] | "all" },
      ) => ({
        ...settings,
        routing: { ...settings.routing, [kind]: transports },
      }),
    ),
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
    mutationFn: (route: AppAccessRequestRoute): Promise<NotificationSettings> =>
      updateNotificationSettings(
        organizationId(),
        "me",
        { routing: { appAccessRequest: route } },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Could not save where you hear about app requests" },
      ),
    ...routingWrite(queryClient, (settings, route: AppAccessRequestRoute) => ({
      ...settings,
      routing: { ...settings.routing, appAccessRequest: route },
    })),
  });
}
