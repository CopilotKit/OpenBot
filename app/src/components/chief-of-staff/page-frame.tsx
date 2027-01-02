import { WorkButton } from "@/components/licence/work-button";
import { useReadOnly } from "@/lib/licence/read-only";
import { OFF_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import {
  type ScheduleClock,
  sayClock,
  sayNext,
} from "@openbot/shared/scheduled-time";
import { QueryObserver, useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useCallback } from "react";
import { IconEye, IconSettings } from "@/components/icons";
import { WHOLE_ROWS } from "@/components/layout/page-parts";
import { PageShell } from "@/components/layout/page-shell";
import {
  followLook,
  sayLookAnswer,
  sayLookFailed,
  useLookFollowed,
} from "@/components/proactivity/look-answer";
import { Button } from "@/components/ui/button";
import {
  DEFAULT_SCHEDULE_MINUTES,
  lookNowMutationOptions,
  setUpChiefOfStaffMutationOptions,
} from "@/lib/chief-of-staff/mutations";
import {
  type ChiefOfStaffAnswer,
  chiefOfStaffQueryOptions,
  seesApps,
} from "@/lib/chief-of-staff/queries";
import { failureSaid } from "@/lib/load-failure";
import { useCheckInPause } from "@/lib/proactive";
import { usePersonClock } from "@/lib/schedule-clock";
import { lookRunning, lookWaitsOnYou } from "@/lib/tasks-list/paused-run";
import { queryClient } from "@/query-client";

/** Back to its settings, from one of their own screens (Schedule, Activity, Instructions). */
export const BACK_TO_SETTINGS = {
  label: "Chief of Staff settings",
  linkProps: { to: "/chief-of-staff/settings" },
} as const;

/** The page's one sentence, under its title. */
export const CHIEF_OF_STAFF_SENTENCE =
  "Looks across your Bots and connectors and tells you what needs you.";

type Configured = NonNullable<ChiefOfStaffAnswer["chiefOfStaff"]>;

/** What the page says behind Learn more: how it works, for whoever asks. */
export const WHAT_IT_DOES =
  "On its schedule it has the Bots it covers look, drops what doesn't need you, and raises the rest in one place. The Bots that report to it look on its schedule, not their own. A Bot that reaches you directly keeps its own schedule and still tells you itself. It never acts for you: anything it suggests asks you first.";

/**
 * When it looks next, as a person says it, at whatever time of day its schedule lands: "Today at
 * 3:00 PM", "Tomorrow at 9:00 AM", or the weekday further out, on the person's own kept clock
 * (`usePersonClock`), the zone named when this device keeps another. A time already past is one the
 * scheduler hasn't picked up yet: it is due, never "Today at" an hour ago. shared/scheduled-time.ts.
 */
export function lookWhen(iso: string, clock: ScheduleClock = {}): string {
  return sayNext(iso, clock);
}

/**
 * A time as the status line says it: the time of day when it is today ("10:02 AM"), and the weekday
 * before it when it isn't ("Tue 2:00 PM"), on the person's own kept clock, the zone named when this
 * device keeps another.
 */
export function clockTime(iso: string, clock: ScheduleClock = {}): string {
  return sayClock(iso, clock);
}

/**
 * The line under the sentence: when it last looked, when it looks next (or that it is paused), and
 * what it covers ("Last looked 10:02 AM · Next at 2:00 PM · 6 Bots, 4 apps"). A look still running
 * says so. A server that doesn't read the person's apps sends no `apps`, and the line names Bots only.
 */
export function statusLine(
  chief: Configured,
  clock: ScheduleClock = {},
  /** Whether OpenBot is read-only for want of a payment, when it doesn't look. */
  readOnly = false,
  /**
   * Whether its check-ins paused because nothing it raised got an answer for 14 days
   * (`useCheckInPause`): Paused, as when the person paused it, and never a next look.
   */
  checksPaused = false,
): string {
  const run = chief.lastRun;
  const bots = `${chief.covered} ${chief.covered === 1 ? "Bot" : "Bots"}`;
  return [
    !run
      ? "Not looked yet"
      : lookWaitsOnYou(run)
        ? "Waiting for you"
        : run.outcome === "running"
          ? "Looking now"
          : `Last looked ${clockTime(run.startedAt, clock)}`,
    chief.paused || checksPaused
      ? "Paused"
      : readOnly
        ? OFF_WHILE_READ_ONLY
        : chief.nextSweepAt
          ? `Next at ${clockTime(chief.nextSweepAt, clock)}`
          : null,
    seesApps(chief)
      ? `${bots}, ${chief.apps} ${chief.apps === 1 ? "connector" : "connectors"}`
      : bots,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The person's Chief of Staff as every screen reads it, a notification's link included: read only.
 * Opening a screen starts nothing, neither its making nor its first look, which run on its schedule,
 * on Look now, or on Set up (`useChiefOfStaff`).
 */
export function useChiefOfStaffRead() {
  const state = useQuery(chiefOfStaffQueryOptions());
  return {
    state,
    chiefOfStaff: state.data?.chiefOfStaff ?? null,
    off: state.data?.off ?? null,
    settingUp: false,
    setUpError: null as Error | null,
  };
}

/**
 * The person's Chief of Staff on its own page. OPENING A SCREEN NEVER DOES ANYTHING; A PRESS DOES
 * (David, 2026-12-31), as React keeps a request a press causes in its handler, never in an Effect
 * that runs because a page was shown (react.dev, "You Might Not Need an Effect"), and as a Claude
 * Code task with no schedule runs only on Run now. So this page only reads: it neither makes one nor
 * runs a first look as it opens.
 *
 * The server makes it, with the defaults (every Bot they use covered and reporting to it, a morning
 * brief at 8:00 on weekdays, then every 4 hours: `CHIEF_OF_STAFF_DEFAULT`), for everyone who uses a
 * Bot, whether or not they ever open this page, so someone who never opens it still gets their
 * brief and their pushes. One that has never looked looks on its schedule, or when they press Look
 * now. A person who has none yet (no Bot used lately, or the server's pass hasn't reached them) is
 * offered Set up (`setUp`): a press, which makes it and runs its first look, after the same no-card
 * check as Look now (`stopIfNeedsCard`).
 *
 * While proactivity is off for the person, there is no Set up: the server refuses, and the page says
 * who turned it off (`off`).
 */
export function useChiefOfStaff() {
  const read = useChiefOfStaffRead();
  const { state } = read;
  const setUp = useMutation(setUpChiefOfStaffMutationOptions(queryClient));
  const missing =
    state.data !== undefined &&
    state.data.chiefOfStaff === null &&
    state.data.off === null;
  const { mutate } = setUp;
  const press = useCallback(() => {
    // Bots can't run until a card is added: the dialog says why, in place of a set-up.
    if (stopIfNeedsCard()) return;
    mutate({ coverage: [], intervalMinutes: DEFAULT_SCHEDULE_MINUTES });
  }, [mutate]);
  return {
    ...read,
    /** Set up, when the person has none and may have one; null otherwise. */
    setUp: missing ? press : null,
    settingUp: setUp.isPending,
    setUpError: setUp.error,
  };
}

/** Look now and Settings, the header's two actions. */
function HeaderActions({ chief }: { chief: Configured | null }) {
  const look = useLookNow(chief);
  // A look paused at its limit waits on the person on the Tasks list; Look now starts a new one.
  const running = look.looking;
  /*
   * Nothing is said under the buttons: what Look now answers is a toast (`sayLookAnswer`), so the
   * header never moves. A look already running, or the one it queued, is the look the person wants:
   * pressing opens it in Chat, here and when the server finds one this page didn't know of yet.
   */
  return (
    <div className="flex items-center gap-2">
      <Button
        aria-label="Chief of Staff settings"
        render={(props) => <Link to="/chief-of-staff/settings" {...props} />}
        size="lg"
        variant="outline"
      >
        <IconSettings />
        <span className="max-sm:sr-only">Settings</span>
      </Button>
      <WorkButton
        starts={!running}
        aria-busy={look.isPending || running}
        data-look-now
        disabled={!chief || look.isPending}
        onClick={() => {
          if (!chief) return;
          if (running) look.open();
          else look.press();
        }}
        size="lg"
      >
        <IconEye />
        {look.isPending ? "Starting…" : running ? "Looking…" : "Look now"}
      </WorkButton>
    </div>
  );
}

/**
 * Look now for the Chief of Staff, wherever it is pressed: its answer said in a toast, a look already
 * under way opened in Chat, its conversation, and a look it queued followed until it ends, then what
 * it found said, with Open to All tasks (`followLook`). `looking` is true from the press until that
 * look ends, wherever it was pressed: every Look now reads as working until then.
 */
export function useLookNow(chief: Configured | null | undefined) {
  const navigate = useNavigate();
  const look = useMutation(lookNowMutationOptions(queryClient));
  const followed = useLookFollowed(chief?.checkInId);
  const open = () => {
    void navigate({ to: "/chief-of-staff" });
  };
  const found = () => {
    void navigate({ to: "/chief-of-staff/tasks" });
  };
  return {
    isPending: look.isPending,
    looking: lookRunning(chief?.lastRun) || followed,
    open,
    press: () => {
      // Bots can't run until a card is added: the dialog says why, in place of a look.
      if (!chief || stopIfNeedsCard()) return;
      const before = chief.lastRun?.startedAt ?? null;
      const pressedAt = Date.now();
      look.mutate(chief.checkInId, {
        onSuccess: (answer) =>
          sayLookAnswer(answer, open, () =>
            followLook({
              checkInId: chief.checkInId,
              before,
              pressedAt,
              runs: new QueryObserver(queryClient, {
                ...chiefOfStaffQueryOptions(),
                select: (state) => state.chiefOfStaff?.lastRun ?? null,
              }),
              found,
            }),
          ),
        onError: sayLookFailed,
      });
    },
  };
}

/** When it last looked, when it looks next and what it covers, under the settings' sentence. */
export function StatusLine({ chief }: { chief: Configured }) {
  const clock = usePersonClock();
  const readOnly = useReadOnly();
  const checksPaused = useCheckInPause(chief.checkInId) !== null;
  return (
    <span
      className="mt-1 block text-muted-foreground text-xs tabular-nums"
      data-last-look={chief.lastRun?.outcome ?? "never"}
      data-last-look-at={chief.lastRun?.startedAt}
      data-slot="chief-of-staff-status"
    >
      {statusLine(chief, clock, readOnly, checksPaused)}
    </span>
  );
}

/**
 * Where routine runs are, said on each Chief of Staff list a person might look for one in (Made,
 * and Done on Tasks), as a link to Routines. Neither list has them: a run is on its routine's page,
 * as ChatGPT keeps a task's runs on Scheduled. FOUND IN DOGFOODING (14 Dec 2026): Made read "what
 * your Chief of Staff and its Bots finished for you" beside Tasks, and a person looked there for that
 * morning's routine run.
 */
export function RoutineRunsAreOnRoutines() {
  return (
    <>
      Routine runs are on{" "}
      <Link
        className="text-foreground underline underline-offset-4 hover:text-primary"
        to="/routines"
      >
        Routines
      </Link>
      .
    </>
  );
}

/** Said while the Chief of Staff is being made, or when it couldn't be. */
export function SetUpNote({
  settingUp,
  setUpError,
}: {
  settingUp: boolean;
  setUpError: Error | null;
}) {
  if (setUpError)
    return (
      <p className="text-destructive text-sm" role="alert">
        {failureSaid(setUpError)}
      </p>
    );
  if (settingUp)
    return (
      <p className="text-muted-foreground text-sm" role="status">
        Getting your Chief of Staff ready…
      </p>
    );
  return null;
}

/** Back to the Chief of Staff's conversation, from its lists. */
const BACK_TO_CHIEF_OF_STAFF = {
  label: "Chief of Staff",
  linkProps: { to: "/chief-of-staff" },
} as const;

/**
 * All tasks and Made: a page each, back to the Chief of Staff's conversation, with its rows
 * in the page's prose column. All tasks keeps Look now. Opening either only reads: no first look,
 * no making one (`useChiefOfStaffRead`), whatever link opened it.
 */
export function ChiefOfStaffFrame({
  title,
  description,
  lookNow = false,
  children,
}: {
  title: string;
  description: ReactNode;
  lookNow?: boolean;
  children: (page: ReturnType<typeof useChiefOfStaffRead>) => ReactNode;
}) {
  const page = useChiefOfStaffRead();
  return (
    <PageShell
      action={lookNow ? <HeaderActions chief={page.chiefOfStaff} /> : undefined}
      backButton={BACK_TO_CHIEF_OF_STAFF}
      className={WHOLE_ROWS}
      description={description}
      title={title}
    >
      <SetUpNote settingUp={page.settingUp} setUpError={page.setUpError} />
      {children(page)}
    </PageShell>
  );
}
