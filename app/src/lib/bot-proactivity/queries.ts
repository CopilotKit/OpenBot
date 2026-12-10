import { queryOptions } from "@tanstack/react-query";
import {
  listEventWakeUpSources,
  listEventWakeUps,
} from "@/lib/api/generated/event-wake-ups/event-wake-ups";
import type {
  EventWakeUp,
  EventWakeUpResponse,
  EventWakeUpSource,
  EventWakeUpSourceOption,
  EventWakeUpSources,
  EventWakeUpTest,
  ProactivityLook,
} from "@/lib/api/generated/model";
import { listProactivityActivity } from "@/lib/api/generated/proactivity-activity/proactivity-activity";
import { organizationId } from "@/lib/api/request";
import { ME } from "@/lib/chief-of-staff/queries";
import { hinted } from "@/lib/live/hinted";
import type { ProactiveSetting } from "@/lib/proactive";
import { intervalLabel } from "@/lib/routines/merged";
import { everyPage } from "@/lib/routines/queries";

export type {
  EventWakeUp,
  EventWakeUpResponse,
  EventWakeUpSource,
  EventWakeUpSourceOption,
  EventWakeUpSources,
  EventWakeUpTest,
  ProactivityLook,
};

export const botProactivityKeys = {
  all: ["bot-proactivity"] as const,
  /** Every Bot's wake-ups: what each `wakeUps` key starts with. */
  wakeUpsAll: ["bot-proactivity", "wake-ups"] as const,
  wakeUps: (checkIds: readonly string[]) =>
    ["bot-proactivity", "wake-ups", [...checkIds].sort()] as const,
  sources: ["bot-proactivity", "wake-up-sources"] as const,
  looks: (botId: string) => ["bot-proactivity", "looks", botId] as const,
};

/**
 * The app events that wake any of a Bot's checks, oldest first, across all its checks: what Wakes
 * when lists. A check has at most 20, so each is one page.
 */
export const botEventWakeUpsQueryOptions = (checkIds: readonly string[]) =>
  queryOptions({
    queryKey: botProactivityKeys.wakeUps(checkIds),
    ...hinted("routines"),
    queryFn: async ({ signal }): Promise<EventWakeUp[]> => {
      const lists = await Promise.all(
        checkIds.map((checkInId) =>
          everyPage(async (params) => {
            const page = await listEventWakeUps(
              organizationId(),
              checkInId,
              params,
              { signal, fallback: "Couldn't load what wakes it." },
            );
            return { items: page.eventWakeUps, nextCursor: page.nextCursor };
          }),
        ),
      );
      return lists.flat();
    },
  });

/**
 * What the person can pick an event from, and only that: each app they connected that sends events,
 * and OpenBot's own senders with whether they work here. Add event offers only these.
 */
export const eventWakeUpSourcesQueryOptions = () =>
  queryOptions({
    queryKey: botProactivityKeys.sources,
    queryFn: ({ signal }): Promise<EventWakeUpSources> =>
      listEventWakeUpSources(organizationId(), {
        signal,
        fallback: "Couldn't load what can wake it.",
      }),
    ...hinted("grants"),
  });

/** How many of a Bot's looks Recent looks shows: the last few, as Notion's agent activity log opens. */
export const RECENT_LOOKS = 10;

/**
 * A Bot's last few looks, newest first, from the proactivity activity log: what woke each, what it
 * read, and how it ended, with app events it checked and did not wake for.
 */
export const botLooksQueryOptions = (botId: string) =>
  queryOptions({
    queryKey: botProactivityKeys.looks(botId),
    queryFn: async ({ signal }): Promise<ProactivityLook[]> => {
      const page = await listProactivityActivity(
        organizationId(),
        ME,
        { botId, limit: RECENT_LOOKS },
        { signal, fallback: "Couldn't load its recent looks." },
      );
      return page.looks;
    },
    ...hinted(["activity", "needsYou"]),
  });

/**
 * One Bot's proactivity, as its Proactivity tab reads it, from the person's proactive checks
 * (`proactiveSettingsQueryOptions`): the checks of this Bot (each one a focus, what it watches),
 * whether it is on, and how often it looks.
 *
 * The Bot is proactive while any of its checks is on. Its one switch turns every one of them on or
 * off together; a Bot with none gets one that watches everything it can read, made in the person's
 * own conversation with it (the server picks that conversation when none is named).
 */
export function botChecks(
  settings: readonly ProactiveSetting[] | undefined,
  botId: string,
): ProactiveSetting[] {
  return (settings ?? []).filter((setting) => setting.botId === botId);
}

/** Whether any of a Bot's checks is on. */
export const isProactive = (checks: readonly ProactiveSetting[]) =>
  checks.some((check) => check.enabled);

/** Whether a Bot looks on the person's Chief of Staff's schedule, as its checks say. */
export const followsChiefOfStaff = (checks: readonly ProactiveSetting[]) =>
  checks.some((check) => check.followsChiefOfStaff);

/**
 * How often a Bot looks on its own: its checks' one interval, or the most often of them when they
 * differ, which is how often it looks at something. Daily for a Bot with none, the server's default.
 */
export function ownInterval(checks: readonly ProactiveSetting[]): number {
  const on = checks.filter((check) => check.enabled);
  const counted = on.length > 0 ? on : checks;
  if (counted.length === 0) return 1440;
  return Math.min(...counted.map((check) => check.intervalMinutes));
}

/** The Schedule row's answer: whose schedule it looks on, or how often it looks on its own. */
export function scheduleLine(checks: readonly ProactiveSetting[]): string {
  if (followsChiefOfStaff(checks)) return "On your Chief of Staff's schedule";
  return intervalLabel(ownInterval(checks));
}

/**
 * The Status row's sentence, in the present tense: how often it looks and that it tells you, or
 * that it doesn't look on its own.
 */
export function proactiveLine(checks: readonly ProactiveSetting[]): string {
  if (!isProactive(checks)) return "Off. It doesn't look on its own.";
  if (followsChiefOfStaff(checks))
    return "Looks on your Chief of Staff's schedule and tells you when something needs you.";
  return `Looks ${intervalLabel(ownInterval(checks)).toLowerCase()} and tells you when something needs you.`;
}

/** The lines of what a Bot has learned, as the person reads them: one point a line. */
export const learnedLines = (content: string) =>
  content.split("\n").filter((line) => line.trim());
