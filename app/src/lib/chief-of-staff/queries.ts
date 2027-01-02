import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  getChiefOfStaff,
  getChiefOfStaffInstructions,
  listChiefOfStaffApps,
  listChiefOfStaffClosedItems,
  listChiefOfStaffCoverage,
  listChiefOfStaffInstructionVersions,
  listChiefOfStaffMade,
} from "@/lib/api/generated/chief-of-staff/chief-of-staff";
import { listEventWakeUps } from "@/lib/api/generated/event-wake-ups/event-wake-ups";
import type {
  ChiefOfStaffApp,
  ChiefOfStaffClosedItem,
  ChiefOfStaffCoveredBot,
  ChiefOfStaffInstructions,
  ChiefOfStaffInstructionVersion,
  ChiefOfStaffMade,
  ChiefOfStaffMadePage,
  ChiefOfStaffState,
  EventWakeUp,
  ProactivityActivityPage,
  ProactivityLook,
  ProactivityUsage,
} from "@/lib/api/generated/model";
import {
  getProactivityUsage,
  listProactivityActivity,
} from "@/lib/api/generated/proactivity-activity/proactivity-activity";
import { organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { hinted } from "@/lib/live/hinted";
import { afterFirstContent } from "@/lib/request-lanes";
import { everyPage } from "@/lib/routines/queries";

/** A person's Chief of Staff is always their own: the API addresses them as `me`. */
export const ME = "me";

/**
 * The person's Chief of Staff, or null before they set one up, and who turned Proactivity off for
 * them when it is off (`off`: `admin` or `person`). The API's `ChiefOfStaffState`.
 */
export type ChiefOfStaffAnswer = ChiefOfStaffState;

/**
 * A Bot the person uses, and how the Chief of Staff covers it: switched on or off (`enabled`), where
 * what it raises goes (`route`: `reports` to the Chief of Staff, or `direct` to the person), and
 * whether it has Proactivity on of its own (`proactive`).
 */
export type CoveredBot = ChiefOfStaffCoveredBot;

/** The instructions the Chief of Staff works to now, their version and whether they are the default. */
export type Instructions = ChiefOfStaffInstructions;

/** One saved version of the instructions, newest first in the history. */
export type InstructionVersion = ChiefOfStaffInstructionVersion;

/** An item a reporting Bot raised, and what the Chief of Staff did with it (`raised` or `held`). */
export type ClosedItem = ChiefOfStaffClosedItem;

/** Something the Chief of Staff or a Bot it covers made for the person: the API's `ChiefOfStaffMade`. */
export type MadeEntry = ChiefOfStaffMade;

/**
 * An app the person connected, and whether the Chief of Staff reads it (`enabled`): only through its
 * actions that read, with their own account. `needsReconnect` when their connection was cut off.
 */
export type ReadApp = ChiefOfStaffApp;

/**
 * Whether this server reads the person's apps for the Chief of Staff, can pause it, and lets them
 * choose its Bot. A server from before them sends none of `apps`, `paused` or `builtIn`, and has no
 * route to ask, so the page shows none of those rows.
 */
export const seesApps = (chiefOfStaff: { apps?: number }) =>
  chiefOfStaff.apps !== undefined;
export const canPause = (chiefOfStaff: { paused?: boolean }) =>
  chiefOfStaff.paused !== undefined;
export const canChooseBot = (chiefOfStaff: { builtIn?: boolean }) =>
  chiefOfStaff.builtIn !== undefined;

/**
 * Whether a Bot reports to the person's Chief of Staff, so a check-in made for it now looks on the
 * Chief of Staff's schedule and a how often of its own would do nothing. It does when the person has
 * a Chief of Staff and the Bot is covered and reports to it; a Bot the coverage list doesn't hold yet
 * is covered, since a Bot the person starts using joins switched on and reporting. The Chief of
 * Staff itself keeps its own. Not known (either read not in, or failed) is false: the Bot keeps the
 * how often it always had.
 */
export function reportsToChiefOfStaff(
  state: ChiefOfStaffAnswer | undefined,
  coverage: readonly CoveredBot[] | undefined,
  botId: string,
): boolean {
  const chiefOfStaff = state?.chiefOfStaff;
  if (!chiefOfStaff || !coverage || !botId) return false;
  if (botId === chiefOfStaff.botId) return false;
  const bot = coverage.find((covered) => covered.botId === botId);
  return bot === undefined || (bot.enabled && bot.route === "reports");
}

export const chiefOfStaffKeys = {
  all: ["chief-of-staff"] as const,
  state: ["chief-of-staff", "state"] as const,
  coverage: ["chief-of-staff", "coverage"] as const,
  apps: ["chief-of-staff", "apps"] as const,
  instructions: ["chief-of-staff", "instructions"] as const,
  versions: ["chief-of-staff", "instructions", "versions"] as const,
  /** Every Bot's and each Bot's list of what it closed: what each `closed` key starts with. */
  closedAll: ["chief-of-staff", "closed"] as const,
  closed: (botId?: string) =>
    ["chief-of-staff", "closed", { botId: botId ?? null }] as const,
  made: ["chief-of-staff", "made"] as const,
  /** Every look, every Bot's or one Bot's: what each `activity` key starts with. */
  activityAll: ["chief-of-staff", "activity"] as const,
  activity: (botId?: string) =>
    ["chief-of-staff", "activity", { botId: botId ?? null }] as const,
  usage: ["chief-of-staff", "usage"] as const,
  wakeUps: (checkInId: string) =>
    ["chief-of-staff", "wake-ups", checkInId] as const,
};

/** A look, or an event checked and not woken for: the API's `ProactivityLook`. */
export type Look = ProactivityLook;

/** How many looks the person's Bots used, today and this week: the API's `ProactivityUsage`. */
export type Usage = ProactivityUsage;

/** How many looks one page of Activity reads. */
const ACTIVITY_PAGE = 30;

/**
 * Every look the person's Bots and Chief of Staff took in the last 30 days, newest first, a page at a
 * time: what woke each, what it read, how it ended and what it cost, and what the Chief of Staff held
 * back. Every Bot's, or one Bot's.
 */
export const chiefOfStaffActivityQueryOptions = (botId?: string) =>
  infiniteQueryOptions({
    queryKey: chiefOfStaffKeys.activity(botId),
    queryFn: ({ pageParam, signal }): Promise<ProactivityActivityPage> =>
      listProactivityActivity(
        organizationId(),
        ME,
        {
          ...(pageParam ? { cursor: pageParam } : {}),
          ...(botId ? { botId } : {}),
          limit: ACTIVITY_PAGE,
        },
        { signal, fallback: "Couldn't load the activity." },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    // A look starts or ends (`activity`); what it raised or held back moves (`needsYou`).
    ...hinted(["activity", "needsYou"]),
  });

/** Looks used today and this week, by Bot and by what woke them, against the daily allowance. */
export const proactivityUsageQueryOptions = () =>
  queryOptions({
    queryKey: chiefOfStaffKeys.usage,
    queryFn: ({ signal }): Promise<Usage> =>
      getProactivityUsage(organizationId(), ME, {
        signal,
        fallback: "Couldn't load how many looks were used.",
      }),
    ...hinted("activity"),
  });

/**
 * The app events that wake the Chief of Staff between its looks, each with its plain-words condition.
 * A check-in holds at most 20, so one page is all of them.
 */
export const chiefOfStaffWakeUpsQueryOptions = (checkInId: string) =>
  queryOptions({
    queryKey: chiefOfStaffKeys.wakeUps(checkInId),
    queryFn: async ({ signal }): Promise<EventWakeUp[]> =>
      (
        await listEventWakeUps(
          organizationId(),
          checkInId,
          {},
          { signal, fallback: "Couldn't load what wakes it." },
        )
      ).eventWakeUps,
  });

/**
 * Read again when a Bot's work moves on (`activity`: a run started or ended, which is when its last
 * run and its next look change) and when something new waits on the person (`needsYou`: what a
 * covered Bot raised, and what the Chief of Staff closed of it).
 */
const LIVE = hinted(["activity", "needsYou"]);

export const chiefOfStaffQueryOptions = () =>
  /*
   * After what a screen shows, unless it is the Chief of Staff's own (its page asks for nothing else
   * first, so it goes at once there): lib/request-lanes.ts.
   */
  queryOptions(
    afterFirstContent({
      queryKey: chiefOfStaffKeys.state,
      queryFn: ({ signal }): Promise<ChiefOfStaffAnswer> =>
        getChiefOfStaff(organizationId(), ME, {
          signal,
          fallback: "Couldn't load your Chief of Staff.",
        }),
      ...LIVE,
    }),
  );

/**
 * Every Bot the person uses, owned first, then by name. Before setup, what setting up would cover:
 * every one switched on, reporting to it.
 */
export const chiefOfStaffCoverageQueryOptions = () =>
  queryOptions({
    queryKey: chiefOfStaffKeys.coverage,
    queryFn: ({ signal }): Promise<CoveredBot[]> =>
      everyPage(async (params) => {
        const page = await listChiefOfStaffCoverage(
          organizationId(),
          ME,
          params,
          { signal, fallback: "Couldn't load the Bots you use." },
        );
        return { items: page.coverage, nextCursor: page.nextCursor };
      }),
    ...hinted("bots"),
  });

/**
 * Every app the person connected, by name, each with whether the Chief of Staff reads it. One they
 * connect later is read too, switched on.
 */
export const chiefOfStaffAppsQueryOptions = () =>
  queryOptions({
    queryKey: chiefOfStaffKeys.apps,
    queryFn: ({ signal }): Promise<ReadApp[]> =>
      everyPage(async (params) => {
        const page = await listChiefOfStaffApps(organizationId(), ME, params, {
          signal,
          fallback: "Couldn't load your connectors.",
        });
        return { items: page.apps, nextCursor: page.nextCursor };
      }),
  });

export const chiefOfStaffInstructionsQueryOptions = () =>
  queryOptions({
    queryKey: chiefOfStaffKeys.instructions,
    queryFn: ({ signal }): Promise<Instructions> =>
      getChiefOfStaffInstructions(organizationId(), ME, {
        signal,
        fallback: "Couldn't load the instructions.",
      }),
  });

export const chiefOfStaffVersionsQueryOptions = () =>
  queryOptions({
    queryKey: chiefOfStaffKeys.versions,
    queryFn: ({ signal }): Promise<InstructionVersion[]> =>
      everyPage(async (params) => {
        const page = await listChiefOfStaffInstructionVersions(
          organizationId(),
          ME,
          params,
          { signal, fallback: "Couldn't load the instructions' history." },
        );
        return { items: page.versions, nextCursor: page.nextCursor };
      }),
  });

/** How many of what was made one page of Made reads. */
const MADE_PAGE = 30;

/**
 * What the Chief of Staff and the Bots it covers made for the person, newest first, a page at a
 * time: the Made tab, as Claude Duet's Make tab lists what it finished. A server from before Made
 * answers 404, which the tab says calmly rather than as a failure.
 */
export const chiefOfStaffMadeQueryOptions = () =>
  infiniteQueryOptions({
    queryKey: chiefOfStaffKeys.made,
    queryFn: ({ pageParam, signal }): Promise<ChiefOfStaffMadePage> =>
      listChiefOfStaffMade(
        organizationId(),
        ME,
        { ...(pageParam ? { cursor: pageParam } : {}), limit: MADE_PAGE },
        { signal, fallback: "Couldn't load what was made." },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    // A server from before Made says 404 every time: asking again only holds the tab back.
    retry: (failures: number, error: Error) =>
      !(error instanceof ClientError && error.status === 404) && failures < 1,
    // Read again when an artifact changes (`apply-hints.ts`).
    ...hinted("artifacts"),
  });

/**
 * What the Chief of Staff closed in the last 30 days, newest first: every Bot's, or one Bot's.
 * Thirty days is short enough to read to the end.
 */
export const chiefOfStaffClosedQueryOptions = (botId?: string) =>
  queryOptions({
    queryKey: chiefOfStaffKeys.closed(botId),
    queryFn: ({ signal }): Promise<ClosedItem[]> =>
      everyPage(async (params) => {
        const page = await listChiefOfStaffClosedItems(
          organizationId(),
          ME,
          { ...params, ...(botId ? { botId } : {}) },
          { signal, fallback: "Couldn't load what it closed." },
        );
        return { items: page.items, nextCursor: page.nextCursor };
      }),
    ...hinted("needsYou"),
  });
