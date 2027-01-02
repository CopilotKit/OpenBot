import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  getBotActivity,
  getBotLifecycle,
  listBotAttention,
  listBotCompletedActivity,
  resetBot,
} from "@/lib/api/generated/bots/bots";
import type {
  AppAccessRequestChannelOption,
  AppAccessRequestRoute,
  BotActivityItem,
  BotActivityItemKind,
  BotActivity as BotActivityModel,
  BotAttention as BotAttentionModel,
  BotLifecycle as BotLifecycleModel,
  BotNotify as BotNotifyModel,
  BotResetCounts,
  BotSpeaksFirst,
  NotificationSettings,
} from "@/lib/api/generated/model";
import { getNotificationSettings } from "@/lib/api/generated/notification-settings/notification-settings";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { hinted } from "@/lib/live/hinted";
import { afterFirstContent } from "@/lib/request-lanes";

/** How loudly one Bot may reach the signed-in person. Badges on the web always show. */
export type BotNotify = BotNotifyModel;
/** `attention` is a ping: what the person's Bots found in their check-ins that needs them. */
export type UpdateKind = "progress" | "decision" | "question" | "attention";
export type UpdateTransport = "slack" | "teams" | "sms" | "push";

/** The signed-in person's own state with one Bot, nobody else's: the API's `BotLifecycle`. */
export type BotLifecycle = BotLifecycleModel;

/** What waits on the signed-in person from one Bot: the API's `BotAttention`. */
export type BotAttention = BotAttentionModel;

/**
 * What waits on the person from every Bot, read to the end. `lastPingId` is the person's newest
 * ping, across all their Bots: one ping folds every Bot's items, so the app sends one browser
 * notification each time it changes, never one per item.
 */
export type AttentionBody = {
  bots: BotAttention[];
  lastPingId: string | null;
  /**
   * The one Bot that speaks first when several want the person at once, as the server orders them
   * (`BotAttentionPage.speaksFirst`). Undefined from a server that doesn't say; null when none does.
   */
  speaksFirst?: BotSpeaksFirst | null;
};

export type ActivityKind = BotActivityItemKind;
export type ActivityItem = BotActivityItem;
export type BotActivity = BotActivityModel;

/** What a reset would delete, per kind, before anything is. */
export type ResetPlan = BotResetCounts;

/** Where each kind of update may go. */
export type UpdateRouting = Record<UpdateKind, UpdateTransport[] | "all">;

export const botLifecycleKeys = {
  all: ["bot-lifecycle"] as const,
  attention: ["bot-lifecycle", "attention"] as const,
  routing: ["bot-lifecycle", "routing"] as const,
  lifecycle: (agentId: string) =>
    ["bot-lifecycle", "lifecycle", agentId] as const,
  activity: (agentId: string) =>
    ["bot-lifecycle", "activity", agentId] as const,
  completed: (agentId: string, after: string) =>
    ["bot-lifecycle", "activity", agentId, "completed", after] as const,
  resetPlan: (agentId: string) =>
    ["bot-lifecycle", "reset-plan", agentId] as const,
};

/**
 * Every page of what the person's Bots have waiting on them.
 *
 * The API pages it, and the badges want every Bot, so this reads to the end. Each page carries the
 * newest ping; the last page's is the newest read. A server that hands back the cursor it was given
 * would never end the list, so a repeated cursor ends it too.
 */
async function everyAttention(signal: AbortSignal): Promise<AttentionBody> {
  const bots: BotAttention[] = [];
  let lastPingId: string | null = null;
  let speaksFirst: BotSpeaksFirst | null | undefined;
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await listBotAttention(
      organizationId(),
      "me",
      { limit: 100, ...(cursor ? { cursor } : {}) },
      { signal, fallback: "Could not load what your Bots need" },
    );
    bots.push(...page.attention);
    lastPingId = page.lastPingId ?? lastPingId;
    // Chosen across every page, so the first page's says it.
    if (speaksFirst === undefined && page.speaksFirst !== undefined)
      speaksFirst = page.speaksFirst;
    if (cursor) seen.add(cursor);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && !seen.has(cursor));
  return {
    bots,
    lastPingId,
    ...(speaksFirst === undefined ? {} : { speaksFirst }),
  };
}

/*
 * One read of the person's Bot attention answers two questions: what each Bot has waiting on the
 * person, and which ping told them last. Both factories share the key, so they are one request
 * polled once, and each component sees only the half it asked for.
 *
 * After what a screen shows: a Bot's badge can follow the conversation the person opened
 * (lib/request-lanes.ts).
 */
const attentionQuery = afterFirstContent({
  queryKey: botLifecycleKeys.attention,
  queryFn: ({ signal }: { signal: AbortSignal }): Promise<AttentionBody> =>
    everyAttention(signal),
  /*
   * Questions, approvals and pings arrive from headless work nobody is watching. The server says so
   * (`approvals`, `needsYou`, `bots`), and this is read again then, not every fifteen seconds.
   */
  ...hinted(["approvals", "needsYou", "bots"]),
});

export function botAttentionQueryOptions() {
  return queryOptions({
    ...attentionQuery,
    select: (body): BotAttention[] => body.bots,
  });
}

/**
 * The same read, whole, for code outside a component that reads it once rather than watching it:
 * `ensureQueryData` hands back what the badge's poll already holds.
 */
export function botAttentionBodyQueryOptions() {
  return queryOptions(attentionQuery);
}

/** The person's newest ping, for the one browser notification each new ping sends. */
export function lastPingQueryOptions() {
  return queryOptions({
    ...attentionQuery,
    select: (body): string | null => body.lastPingId,
  });
}

export function botLifecycleQueryOptions(agentId: string) {
  return queryOptions({
    queryKey: botLifecycleKeys.lifecycle(agentId),
    queryFn: ({ signal }): Promise<BotLifecycle> =>
      getBotLifecycle(organizationId(), agentId, {
        signal,
        fallback: "Could not load this Bot's state",
      }),
  });
}

export function botActivityQueryOptions(agentId: string) {
  return queryOptions({
    queryKey: botLifecycleKeys.activity(agentId),
    queryFn: ({ signal }): Promise<BotActivity> =>
      getBotActivity(organizationId(), agentId, {
        signal,
        fallback: "Could not load this Bot's activity",
      }),
    // Read again when the server says what the Bot is doing for the person changed (`activity`).
    ...hinted("activity"),
  });
}

/** One page of the Bot's finished work, newest first, and the cursor of the page after it. */
export type CompletedActivityPage = {
  completed: ActivityItem[];
  nextCursor: string | null;
};

/** How many finished items each Show more reads: as many as the activity holds to start with. */
export const COMPLETED_PAGE_SIZE = 25;

/**
 * The Bot's finished work past what its activity holds, a page at a time, from `after`: the
 * activity's `completedNextCursor`. Keyed by it, so when newer work finishes and the activity's
 * newest 25 move on, the pages start again after them and nothing falls between the two.
 */
export function botCompletedActivityPagesQueryOptions(
  agentId: string,
  after: string,
) {
  return infiniteQueryOptions({
    queryKey: botLifecycleKeys.completed(agentId, after),
    initialPageParam: after,
    queryFn: async ({ pageParam, signal }): Promise<CompletedActivityPage> => {
      const page = await listBotCompletedActivity(
        organizationId(),
        agentId,
        { limit: COMPLETED_PAGE_SIZE, cursor: pageParam },
        { signal, fallback: "Could not load more of this Bot's finished work" },
      );
      return { completed: page.completed, nextCursor: page.nextCursor };
    },
    getNextPageParam: (page: CompletedActivityPage) =>
      page.nextCursor ?? undefined,
    // Read again when what the Bot is doing for the person changes, as its activity is.
    ...hinted("activity"),
  });
}

/**
 * What a reset would delete: the reset itself, asked only to count (`validateOnly` true), which
 * deletes nothing. Each count is a new request, so each carries a fresh key.
 */
export function botResetPlanQueryOptions(agentId: string) {
  return queryOptions({
    queryKey: botLifecycleKeys.resetPlan(agentId),
    queryFn: async ({ signal }): Promise<ResetPlan> =>
      (
        await resetBot(
          organizationId(),
          agentId,
          { validateOnly: true },
          { "Idempotency-Key": idempotencyKey() },
          { signal, fallback: "Could not count what a reset would delete" },
        )
      ).deleted,
    // A notice about what will be deleted must be current, not cached.
    staleTime: 0,
  });
}

/**
 * Where an admin hears that someone asked for access to an app (`route`), and the ways OpenBot can
 * tell them here (`channels`), in the order the server lists them. `all` until they choose.
 */
export type AppAccessRequestRouting = {
  route: AppAccessRequestRoute;
  channels: AppAccessRequestChannelOption[];
};

/*
 * The person's notification settings, read once: where each kind of update goes, and where an
 * admin hears about requests for apps. Every factory below shares the key, so the Notifications
 * screen's sections and the notice for a new request are one request, and one save refreshes all.
 */
const notificationSettingsQuery = {
  queryKey: botLifecycleKeys.routing,
  queryFn: async ({
    signal,
  }: {
    signal: AbortSignal;
  }): Promise<NotificationSettings> =>
    getNotificationSettings(organizationId(), "me", {
      signal,
      fallback: "Could not load where your updates go",
    }),
};

/** The whole answer, for code outside a component that reads it once (`fetchQuery`). */
export function notificationSettingsQueryOptions() {
  return queryOptions(notificationSettingsQuery);
}

/** Where each kind of update may go: the person's own notification settings, through the API. */
export function updateRoutingQueryOptions() {
  return queryOptions({
    ...notificationSettingsQuery,
    select: (settings): UpdateRouting => settings.routing,
  });
}

/** Where an admin hears about requests for apps, and the ways they could. */
export function appAccessRequestRoutingQueryOptions() {
  return queryOptions({
    ...notificationSettingsQuery,
    select: appAccessRequestRoutingOf,
  });
}

/**
 * The settings' answer about requests for apps. An OpenBot from before it said answers with
 * neither: every way, and no way to choose.
 */
export function appAccessRequestRoutingOf(
  settings: NotificationSettings,
): AppAccessRequestRouting {
  return {
    route: settings.routing.appAccessRequest ?? "all",
    channels: settings.appAccessRequestChannels ?? [],
  };
}
