import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef } from "react";
import { NeedsYouCount } from "@/components/bot-profile/attention";
import { IconEye, IconSettings } from "@/components/icons";
import { PageHeader, WHOLE_ROWS } from "@/components/layout/page-parts";
import { PageShell } from "@/components/layout/page-shell";
import {
  SidebarToggle,
  useSidebarToggleVisible,
} from "@/components/layout/sidebar-toggle";
import {
  sayLookAnswer,
  sayLookFailed,
} from "@/components/proactivity/look-answer";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import { needsYouSaid } from "@/lib/tasks-list/groups";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { useNeedsYouCount } from "./needs-you-count";
import { useFirstLook } from "./sees-more";

/** Back to its settings, from one of their own screens (Schedule, Activity, Instructions). */
export const BACK_TO_SETTINGS = {
  label: "Chief of Staff settings",
  linkProps: { to: "/chief-of-staff/settings" },
} as const;

/** The page's one sentence, under its title. */
export const CHIEF_OF_STAFF_SENTENCE =
  "Looks across your Bots and apps and tells you what needs you.";

export type ChiefOfStaffTab = "chat" | "tasks" | "made";

type Configured = NonNullable<ChiefOfStaffAnswer["chiefOfStaff"]>;

/** What the page says behind Learn more: how it works, for whoever asks. */
export const WHAT_IT_DOES =
  "On its schedule it has the Bots it covers look, drops what doesn't need you, and raises the rest in one place. The Bots that report to it look on its schedule, not their own. A Bot that reaches you directly keeps its own schedule and still tells you itself. It never acts for you: anything it suggests asks you first.";

/**
 * When it looks next, as a person says it, at whatever time of day its schedule lands: "Today at
 * 3:00 PM", "Tomorrow at 9:00 AM", or the weekday further out, in the person's own time zone. A time
 * already past is one the scheduler hasn't picked up yet: it is due, never "Today at" an hour ago.
 */
export function lookWhen(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return iso;
  if (at.getTime() <= now.getTime()) return "Due now";
  const time = at.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  const day = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(at) - day(now)) / 86_400_000);
  if (days <= 0) return `Today at ${time}`;
  if (days === 1) return `Tomorrow at ${time}`;
  return `${at.toLocaleDateString(undefined, { weekday: "long" })} at ${time}`;
}

/**
 * A time as the status line says it: the time of day when it is today ("10:02 AM"), and the weekday
 * before it when it isn't ("Tue 2:00 PM"), in the person's own time zone.
 */
export function clockTime(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return iso;
  const time = at.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return at.toDateString() === now.toDateString()
    ? time
    : `${at.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
}

/**
 * The line under the sentence: when it last looked, when it looks next (or that it is paused), and
 * what it covers ("Last looked 10:02 AM · Next at 2:00 PM · 6 Bots, 4 apps"). A look still running
 * says so. A server that doesn't read the person's apps sends no `apps`, and the line names Bots only.
 */
export function statusLine(chief: Configured, now: Date = new Date()): string {
  const run = chief.lastRun;
  const bots = `${chief.covered} ${chief.covered === 1 ? "Bot" : "Bots"}`;
  return [
    !run
      ? "Not looked yet"
      : run.outcome === "running"
        ? "Looking now"
        : `Last looked ${clockTime(run.startedAt, now)}`,
    chief.paused
      ? "Paused"
      : chief.nextSweepAt
        ? `Next at ${clockTime(chief.nextSweepAt, now)}`
        : null,
    seesApps(chief)
      ? `${bots}, ${chief.apps} ${chief.apps === 1 ? "app" : "apps"}`
      : bots,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The person's Chief of Staff, which is simply there (decision 1, David 2026-12-09). The server
 * makes it, with the defaults (every Bot they use covered and reporting to it, a morning brief at
 * 8:00 on weekdays, then every 4 hours: `CHIEF_OF_STAFF_DEFAULT`), for everyone who uses a Bot,
 * whether or not they ever open this page, and on any read of it, from any client. So someone who
 * never opens it still gets their brief and their pushes. There is no setup step.
 *
 * One that has never looked runs its first look as the page opens, live in its conversation
 * (`useFirstLook`), on whichever tab the page opens.
 *
 * Making it here as well, when a read finds none (a server from before it made them itself), is a
 * fallback that changes nothing otherwise: the server's set-up finds one already made and answers
 * it, so a second press from another tab changes nothing.
 *
 * While proactivity is off for the person, it is not made: the server refuses, and the page says who
 * turned it off (`off`).
 */
export function useChiefOfStaff() {
  const state = useQuery(chiefOfStaffQueryOptions());
  const setUp = useMutation(setUpChiefOfStaffMutationOptions(queryClient));
  const asked = useRef(false);
  const missing =
    state.data !== undefined &&
    state.data.chiefOfStaff === null &&
    state.data.off === null;
  useEffect(() => {
    if (!missing || asked.current) return;
    asked.current = true;
    setUp.mutate({ coverage: [], intervalMinutes: DEFAULT_SCHEDULE_MINUTES });
  }, [missing, setUp]);
  const chiefOfStaff = state.data?.chiefOfStaff ?? null;
  const off = state.data?.off ?? null;
  const firstLook = useFirstLook(chiefOfStaff, off);
  return {
    state,
    chiefOfStaff,
    off,
    settingUp: setUp.isPending || (missing && !setUp.isError),
    setUpError: setUp.error ?? firstLook.error,
  };
}

/** Look now and Settings, the header's two actions. */
function HeaderActions({ chief }: { chief: Configured | null }) {
  const look = useLookNow();
  const running = chief?.lastRun?.outcome === "running";
  /*
   * Nothing is said under the buttons: what Look now answers is a toast (`sayLookAnswer`), so the
   * header never moves. A look already running is the look the person wants: pressing opens it in
   * Chat, here and when the server finds one this page didn't know of yet.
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
      <Button
        data-look-now
        disabled={!chief || look.isPending}
        onClick={() => {
          if (!chief) return;
          if (running) look.open();
          else look.press(chief.checkInId);
        }}
        size="lg"
      >
        <IconEye />
        {look.isPending ? "Starting…" : running ? "Looking…" : "Look now"}
      </Button>
    </div>
  );
}

/**
 * Look now for the Chief of Staff, wherever it is pressed: its answer said in a toast, and a look
 * already under way opened in Chat, its conversation.
 */
export function useLookNow() {
  const navigate = useNavigate();
  const look = useMutation(lookNowMutationOptions(queryClient));
  const open = () => {
    void navigate({ to: "/chief-of-staff" });
  };
  return {
    isPending: look.isPending,
    open,
    press: (checkInId: string) =>
      look.mutate(checkInId, {
        onSuccess: (answer) => sayLookAnswer(answer, open),
        onError: sayLookFailed,
      }),
  };
}

/** The sentence, and the status line under it once there is a Chief of Staff. */
function description(chief: Configured | null) {
  return (
    <>
      {CHIEF_OF_STAFF_SENTENCE}
      {chief ? (
        <span
          className="mt-1 block text-muted-foreground text-xs tabular-nums"
          data-slot="chief-of-staff-status"
        >
          {statusLine(chief)}
        </span>
      ) : null}
    </>
  );
}

/**
 * The header every tab shares: the title, the sentence and the status line under it, Look now and
 * Settings. A skipped Look now says why under it, in the server's sentence.
 */
function Header({ chief }: { chief: Configured | null }) {
  return (
    <PageHeader
      action={<HeaderActions chief={chief} />}
      description={description(chief)}
      title="Chief of Staff"
    />
  );
}

/**
 * Chat, Tasks and Made, each a page of its own with an address, as the Bots page draws its tabs
 * (`BotsNavigation`). Chat opens first, as in Claude Duet. Tasks carries the Needs you count.
 */
export function ChiefOfStaffTabs({ tab }: { tab: ChiefOfStaffTab }) {
  const count = useNeedsYouCount();
  const trigger = (
    value: ChiefOfStaffTab,
    to: "/chief-of-staff" | "/chief-of-staff/tasks" | "/chief-of-staff/made",
    label: ReactNode,
  ) => (
    <TabsTrigger
      nativeButton={false}
      render={
        <Link
          activeOptions={{ exact: true }}
          aria-current={tab === value ? "page" : undefined}
          to={to}
        />
      }
      value={value}
    >
      {label}
    </TabsTrigger>
  );
  return (
    <nav aria-label="Chief of Staff pages" className="flex items-center gap-2">
      <Tabs value={tab}>
        <TabsList variant="line">
          {trigger("chat", "/chief-of-staff", "Chat")}
          {trigger(
            "tasks",
            "/chief-of-staff/tasks",
            <>
              Tasks
              {count > 0 ? (
                <NeedsYouCount
                  className="ml-0"
                  count={count}
                  label={needsYouSaid(count)}
                />
              ) : null}
            </>,
          )}
          {trigger("made", "/chief-of-staff/made", "Made")}
        </TabsList>
      </Tabs>
    </nav>
  );
}

/** Said while the Chief of Staff is being made, or when it couldn't be. */
function SetUpNote({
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

/**
 * Tasks and Made: the header, the tabs, and the tab's rows in the page's prose column.
 */
export function ChiefOfStaffFrame({
  tab,
  children,
}: {
  tab: Exclude<ChiefOfStaffTab, "chat">;
  children: (page: ReturnType<typeof useChiefOfStaff>) => ReactNode;
}) {
  const page = useChiefOfStaff();
  return (
    <PageShell
      className={WHOLE_ROWS}
      action={<HeaderActions chief={page.chiefOfStaff} />}
      description={description(page.chiefOfStaff)}
      title="Chief of Staff"
    >
      <ChiefOfStaffTabs tab={tab} />
      {/*
       * Straight into the column, no wrapper: the column sets what comes first under the tabs 32px
       * below them, as on the Bots page. Inside a wrapper, the first section kept its own 48px on top.
       */}
      <SetUpNote settingUp={page.settingUp} setUpError={page.setUpError} />
      {children(page)}
    </PageShell>
  );
}

/**
 * Chat: the same header and tabs, centred as on the other tabs, over the Chief of Staff's
 * conversation, which takes the rest of the pane, full width, as a conversation does.
 */
export function ChiefOfStaffChatFrame({
  children,
}: {
  children: (page: ReturnType<typeof useChiefOfStaff>) => ReactNode;
}) {
  const page = useChiefOfStaff();
  const toggle = useSidebarToggleVisible();
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {toggle ? (
        <div className="flex h-14 w-full items-center gap-1 px-3">
          <SidebarToggle />
        </div>
      ) : null}
      <div
        className={cn(
          "mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-6 px-4",
          toggle ? "pt-8" : "pt-12",
        )}
      >
        <Header chief={page.chiefOfStaff} />
        <ChiefOfStaffTabs tab="chat" />
        <SetUpNote settingUp={page.settingUp} setUpError={page.setUpError} />
      </div>
      <div className="mt-2 flex min-h-0 flex-1 flex-col border-border border-t">
        {children(page)}
      </div>
    </div>
  );
}
