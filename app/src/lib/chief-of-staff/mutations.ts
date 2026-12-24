import { CHIEF_OF_STAFF_DEFAULT } from "@openbot/shared/chief-of-staff-schedule";
import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  chooseChiefOfStaffBot,
  resetChiefOfStaffInstructions,
  setUpChiefOfStaff,
  updateChiefOfStaff,
  updateChiefOfStaffApps,
  updateChiefOfStaffCoverage,
  updateChiefOfStaffInstructions,
  updateChiefOfStaffSchedule,
} from "@/lib/api/generated/chief-of-staff/chief-of-staff";
import type {
  ChiefOfStaffAppChange,
  ChiefOfStaffCoverageChange,
  RaisedHeldBackItem,
} from "@/lib/api/generated/model";
import { raiseHeldBackItem } from "@/lib/api/generated/proactivity-activity/proactivity-activity";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { channelKeys } from "@/lib/channels/queries";
import { inBackground } from "@/lib/in-background";
import {
  proactiveKeys,
  type RunNowAnswer,
  runProactiveNow,
} from "@/lib/proactive";
import { tasksListKeys } from "@/lib/tasks-list/queries";
import {
  type ChiefOfStaffAnswer,
  type CoveredBot,
  chiefOfStaffKeys,
  type Instructions,
  ME,
  type ReadApp,
} from "./queries";

/** One app switched on or off for the Chief of Staff. */
export type AppChange = ChiefOfStaffAppChange;

/**
 * One Bot's change to what the Chief of Staff covers: switched on or off (`enabled`), and where what
 * it raises goes (`route`). Only the fields sent change.
 */
export type CoverageChange = ChiefOfStaffCoverageChange;

/** A fresh key for each write a person asks for. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/**
 * Everything about the Chief of Staff, read again behind the screen: the write does not wait. The
 * person's check-ins too: which follow the Chief of Staff, and when each runs next, change with it.
 */
const refresh = (queryClient: QueryClient) =>
  inBackground(
    queryClient.invalidateQueries({ queryKey: chiefOfStaffKeys.all }),
    queryClient.invalidateQueries({ queryKey: proactiveKeys.settings }),
  );

/**
 * How often the Chief of Staff looks when nobody chose, from the one default every surface reads
 * (shared/chief-of-staff-schedule.ts). A server from before Proactivity 2 used another when none was
 * sent.
 */
export const DEFAULT_SCHEDULE_MINUTES = CHIEF_OF_STAFF_DEFAULT.intervalMinutes;

/**
 * What Set up sends: the coverage changes, and how often it looks. The default is what the server
 * does when none is sent, so only another choice is sent, every hour included: hourly stays a choice
 * the person makes, and the server keeps it as theirs.
 */
export type SetUpInput = {
  coverage: CoverageChange[];
  intervalMinutes: number;
};

/**
 * Set up the person's Chief of Staff: every Bot they use covered and reporting to it, except the
 * changes sent, on the schedule chosen. The answer is the Chief of Staff, whose conversation the first
 * look runs in, live; the screen opens it on success (`chiefOfStaff.conversationId`). That
 * conversation is new, so the sidebar's list is read again too.
 */
export const setUpChiefOfStaffMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({
      coverage,
      intervalMinutes,
    }: SetUpInput): Promise<ChiefOfStaffAnswer> =>
      setUpChiefOfStaff(
        organizationId(),
        ME,
        once(),
        {
          ...(coverage.length > 0 ? { coverage } : {}),
          ...(intervalMinutes !== DEFAULT_SCHEDULE_MINUTES
            ? { intervalMinutes }
            : {}),
        },
        { fallback: "Couldn't set up your Chief of Staff. Try again." },
      ),
    onSuccess: (state) => {
      queryClient.setQueryData(chiefOfStaffKeys.state, state);
      refresh(queryClient);
      inBackground(
        queryClient.invalidateQueries({ queryKey: channelKeys.list() }),
      );
    },
  });

/**
 * Change how often the Chief of Staff looks. The Bots that report to it look on this schedule too, so
 * their check-ins' next run changes with it: those are read again behind the screen. The answer is
 * the Chief of Staff on its new schedule.
 */
export const updateChiefOfStaffScheduleMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: (intervalMinutes: number): Promise<ChiefOfStaffAnswer> =>
      updateChiefOfStaffSchedule(
        organizationId(),
        ME,
        { intervalMinutes },
        once(),
        { fallback: "Couldn't change how often it looks. Try again." },
      ),
    onSuccess: (state) => {
      queryClient.setQueryData(chiefOfStaffKeys.state, state);
      refresh(queryClient);
    },
  });

/**
 * Change what the Chief of Staff covers: a switch or a route, on one Bot. The answer is every Bot
 * the person uses, as saved, which is the list itself.
 */
export const updateChiefOfStaffCoverageMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: async (change: CoverageChange): Promise<CoveredBot[]> =>
      (
        await updateChiefOfStaffCoverage(
          organizationId(),
          ME,
          { bots: [change] },
          once(),
          { fallback: "Couldn't change what it covers. Try again." },
        )
      ).coverage,
    onSuccess: (coverage) => {
      queryClient.setQueryData(chiefOfStaffKeys.coverage, coverage);
      refresh(queryClient);
    },
  });

/**
 * Run the first look of a Chief of Staff the person has but that has never looked (one a read made):
 * the same set-up call, with nothing to change, which runs that look now, live, in its conversation.
 * The page calls this once when it opens, so nobody has to press Set up for a Chief of Staff they
 * already have.
 */
export const firstLookMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (): Promise<ChiefOfStaffAnswer> =>
      setUpChiefOfStaff(
        organizationId(),
        ME,
        once(),
        {},
        {
          fallback: "Couldn't start its first look. Try again in a moment.",
        },
      ),
    onSuccess: (state) => {
      queryClient.setQueryData(chiefOfStaffKeys.state, state);
      refresh(queryClient);
      inBackground(
        queryClient.invalidateQueries({ queryKey: channelKeys.list() }),
      );
    },
  });

/**
 * Pause the Chief of Staff, or start it again. Paused, it doesn't look and the Bots that report to it
 * look on their own schedules, so their check-ins are read again too. The answer is the Chief of
 * Staff as saved.
 */
export const pauseChiefOfStaffMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (paused: boolean): Promise<ChiefOfStaffAnswer> =>
      updateChiefOfStaff(organizationId(), ME, { paused }, once(), {
        fallback: paused
          ? "Couldn't pause it. Try again."
          : "Couldn't start it again. Try again.",
      }),
    onSuccess: (state) => {
      queryClient.setQueryData(chiefOfStaffKeys.state, state);
      refresh(queryClient);
    },
  });

/**
 * Make one of the person's own Bots their Chief of Staff, or, with null, the one OpenBot makes for
 * the role. Everything it was set to carries over; its conversation may be another, so the sidebar's
 * list is read again too.
 */
export const chooseChiefOfStaffBotMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: (botId: string | null): Promise<ChiefOfStaffAnswer> =>
      chooseChiefOfStaffBot(organizationId(), ME, { botId }, once(), {
        fallback:
          "Couldn't change which Bot is your Chief of Staff. Try again.",
      }),
    onSuccess: (state) => {
      queryClient.setQueryData(chiefOfStaffKeys.state, state);
      refresh(queryClient);
      inBackground(
        queryClient.invalidateQueries({ queryKey: channelKeys.list() }),
      );
    },
  });

/**
 * Switch one app on or off for the Chief of Staff. The answer is every app the person connected, as
 * saved, which is the list itself; the Chief of Staff's count of apps is read again behind it.
 */
export const updateChiefOfStaffAppsMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: async (change: AppChange): Promise<ReadApp[]> =>
      (
        await updateChiefOfStaffApps(
          organizationId(),
          ME,
          { apps: [change] },
          once(),
          { fallback: "Couldn't change which connectors it reads. Try again." },
        )
      ).apps,
    onSuccess: (apps) => {
      queryClient.setQueryData(chiefOfStaffKeys.apps, apps);
      refresh(queryClient);
    },
  });

const INSTRUCTIONS_FALLBACK = "Couldn't save the instructions. Try again.";

/** Put the instructions the server answered in place, and read the history again. */
const withInstructions =
  (queryClient: QueryClient) => (instructions: Instructions) => {
    queryClient.setQueryData(chiefOfStaffKeys.instructions, instructions);
    inBackground(
      queryClient.invalidateQueries({ queryKey: chiefOfStaffKeys.all }),
    );
  };

/** Save new instructions, as a new version in the history. */
export const updateChiefOfStaffInstructionsMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: (text: string): Promise<Instructions> =>
      updateChiefOfStaffInstructions(organizationId(), ME, { text }, once(), {
        fallback: INSTRUCTIONS_FALLBACK,
      }),
    onSuccess: withInstructions(queryClient),
  });

/**
 * Look now: the Chief of Staff's own check-in run at once, as the header's Look now button asks. When
 * a look is already under way the server starts none and gives that one (`look`), which the page
 * opens in Chat; one that ran minutes ago is given to open. The answer's sentence is a toast
 * (`sayLookAnswer`). Its state is read again behind the screen, so Last looked moves.
 */
export const lookNowMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (checkInId: string): Promise<RunNowAnswer> =>
      runProactiveNow(checkInId),
    onSuccess: () => refresh(queryClient),
  });

/**
 * Raise anyway: an item the Chief of Staff weighed and held back comes to the person after all, as
 * one of its own naming the Bot it came from, and the Chief of Staff learns they wanted it. Raising
 * one already raised changes nothing. Activity and the Tasks list are read again behind the screen.
 */
export const raiseHeldBackMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (itemId: string): Promise<RaisedHeldBackItem> =>
      raiseHeldBackItem(organizationId(), ME, itemId, once(), {
        fallback: "Couldn't raise this. Try again.",
      }),
    onSuccess: () =>
      inBackground(
        queryClient.invalidateQueries({
          queryKey: chiefOfStaffKeys.activityAll,
        }),
        queryClient.invalidateQueries({ queryKey: tasksListKeys.all }),
      ),
  });

/** Put back OpenBot's current default instructions, as a new version in the history. */
export const resetChiefOfStaffInstructionsMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: (): Promise<Instructions> =>
      resetChiefOfStaffInstructions(organizationId(), ME, once(), {
        fallback: "Couldn't reset the instructions. Try again.",
      }),
    onSuccess: withInstructions(queryClient),
  });
