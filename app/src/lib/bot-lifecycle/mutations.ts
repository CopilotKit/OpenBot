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
  AppAccessRequestChannel,
  AppAccessRequestRoute,
  NotificationSettings,
  UpdateNotificationSettingsRequest,
} from "@/lib/api/generated/model";
import {
  updateBotNotificationSettings,
  updateNotificationSettings,
} from "@/lib/api/generated/notification-settings/notification-settings";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { channelKeys } from "@/lib/channels/queries";
import { inBackground } from "@/lib/in-background";
import { takesListEntryChanges } from "@/lib/list-change";
import { type Drawn, drawAnswer, optimistically } from "@/lib/optimistic";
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
    // What the server answers is the Bot's lifecycle as it now stands, with another switch of the
    // Bot's still on its way drawn on it (`drawAnswer`).
    onSuccess: (lifecycle, { agentId }, kept) =>
      drawAnswer(
        queryClient,
        botLifecycleKeys.lifecycle(agentId),
        lifecycle,
        kept,
      ),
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
  // Another switch still on its way stays drawn on the answer (`drawAnswer`).
  onSuccess: (
    settings: NotificationSettings,
    _variables: Variables,
    kept: { drawn?: Drawn } | undefined,
  ) => drawAnswer(queryClient, botLifecycleKeys.routing, settings, kept),
});

/**
 * One switch of one kind of update: `transports` is the kind's route as the screen draws it once
 * pressed, and `toggle` the one way switched. Only that way is sent (`routingChanges`), and the server
 * turns it on or off in the route as it stores it now, so a way switched on another device since
 * stays as it was left there; sending the whole route as this screen read it wrote that back (a lost
 * update). One kind at a time, so a change on one device keeps the kinds another changed.
 *
 * A server that doesn't say `listEntryChanges` needs the whole route: it gets `transports`, as every
 * change was sent before.
 */
export function setUpdateRoutingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      kind: UpdateKind;
      transports: UpdateTransport[] | "all";
      toggle: { transport: UpdateTransport; on: boolean };
    }): Promise<NotificationSettings> => {
      const { kind, transports, toggle } = variables;
      return updateNotificationSettings(
        organizationId(),
        "me",
        (await takesListEntryChanges(queryClient))
          ? ({
              routingChanges: {
                [kind]: toggle.on
                  ? { add: [toggle.transport] }
                  : { remove: [toggle.transport] },
              },
            } as UpdateNotificationSettingsRequest)
          : ({
              routing: { [kind]: transports },
            } as UpdateNotificationSettingsRequest),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Could not save where updates go" },
      );
    },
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
 * Where an admin hears that someone asked for access to an app: `route` as the screen draws it once
 * pressed (`all`, or only the ways listed), and the one way switched. Only that way is sent, as
 * {@link setUpdateRoutingMutationOptions} sends one, and only this kind, so a change made to another
 * kind on another device is kept.
 */
export function setAppAccessRequestRouteMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (variables: {
      route: AppAccessRequestRoute;
      /** Null for a way the server offers that this app doesn't know: the route then goes whole. */
      toggle: { channel: AppAccessRequestChannel; on: boolean } | null;
    }): Promise<NotificationSettings> => {
      const { route, toggle } = variables;
      return updateNotificationSettings(
        organizationId(),
        "me",
        toggle && (await takesListEntryChanges(queryClient))
          ? {
              routingChanges: {
                appAccessRequest: toggle.on
                  ? { add: [toggle.channel] }
                  : { remove: [toggle.channel] },
              },
            }
          : { routing: { appAccessRequest: route } },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Could not save where you hear about connector requests" },
      );
    },
    ...routingWrite(
      queryClient,
      (settings, { route }: { route: AppAccessRequestRoute }) => ({
        ...settings,
        routing: { ...settings.routing, appAccessRequest: route },
      }),
    ),
  });
}
