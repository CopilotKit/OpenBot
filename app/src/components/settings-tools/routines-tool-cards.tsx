import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import {
  IconAlertTriangle,
  IconChevronRight,
  IconClock,
  IconEye,
  IconPlayerPause,
  IconTarget,
  IconWebhook,
} from "@/components/icons";
import { KIND_ICON, KIND_LABEL } from "@/components/responsibilities/triggers";
import { watchedSubject } from "@/lib/proactive";
import { checkStopped, stoppedLabel } from "@/lib/run-stop";
import { lookWaitsOnYou } from "@/lib/tasks-list/paused-run";
import { cn } from "@/lib/utils";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import { SettingsChangeCard, settingsChangeOf } from "./settings-change-card";
import {
  NotSet,
  SettingsReadCard,
  SettingsRow,
  SettingsSection,
} from "./settings-read-card";

/**
 * The cards the Routines app's tools draw when they do what a Routines screen does: `run_routine`
 * (Run now on a routine's page), `delete_goal` (Delete goal on a goal's page), and the check-ins'
 * `list_check_ins`, `update_check_in` and `delete_check_in` (a check-in's page). Each reads as the
 * screen it stands for, in its words and with its marks (the Routines list's clock, target and eye),
 * and opens that screen.
 *
 * Drawn from the tool's JSON as the server writes it, live and after a
 * reload, and from the arguments alone while it runs or when it was refused.
 */

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** A Bot as an answer names it. */
function botName(value: unknown): string | null {
  return text(object(value)?.name);
}

/* ------------------------------------------------------------------------------------------------
 * run_routine
 * ---------------------------------------------------------------------------------------------- */

type RoutineShown = {
  id: string;
  title: string | null;
  instruction: string;
  schedule: string;
  timezone: string;
  bot: string | null;
  conversation: string | null;
};

function routineOf(value: unknown): RoutineShown | null {
  const routine = object(value);
  const id = text(routine?.id);
  if (!routine || !id) return null;
  return {
    id,
    title: text(routine.title),
    instruction: text(routine.instruction) ?? "",
    schedule: text(routine.schedule) ?? "",
    timezone: text(routine.timezone) ?? "",
    bot: botName(routine.bot),
    conversation: text(object(routine.conversation)?.title),
  };
}

export function RunRoutineCard({
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const routine = routineOf(output?.routine);
  return (
    <SettingsChangeCard
      change={null}
      icon={IconClock}
      state={state}
      stateLabels={{
        running: "Starting",
        done: "Started",
        refused: "Didn't run",
      }}
      title={routine?.title ?? "Run a routine now"}
      {...(reason ? { reason } : {})}
      {...(routine
        ? {
            link: {
              to: `/routines/schedules/${routine.id}`,
              label: "Open routine",
            },
          }
        : {})}
    >
      {routine && state === "done" ? (
        <>
          <p className="text-sm" data-started>
            {routine.bot ?? "Its Bot"} is running it now, for real, and posts
            what it did in{" "}
            {routine.conversation
              ? `“${routine.conversation}”`
              : "its conversation"}
            .
          </p>
          <SettingsSection title="Routine">
            <SettingsRow label="What it does" stacked>
              {routine.instruction}
            </SettingsRow>
            <SettingsRow label="When">
              {routine.schedule}
              {routine.timezone ? (
                <span className="text-muted-foreground">
                  {" "}
                  ({routine.timezone})
                </span>
              ) : null}
            </SettingsRow>
            <SettingsRow label="Bot">
              {routine.bot ?? <NotSet>A Bot</NotSet>}
            </SettingsRow>
          </SettingsSection>
        </>
      ) : null}
    </SettingsChangeCard>
  );
}

/**
 * The ask before Run now: the sentence, then what the run does, as the done card draws the routine.
 * A run changes nothing about the routine, so its rows are values, never a before and an after: the
 * shared rows drew "Not set" over each one, as if running the routine made it. The server sends each
 * as a row with nothing before it (`prepareRoutineOperationCall` on the server).
 */
export const RunRoutineApproval: SettingsApprovalBody = ({ change }) => {
  const rows = (change.changes ?? []).filter(
    (row): row is typeof row & { after: string } => Boolean(row.after?.trim()),
  );
  return (
    <div className="flex flex-col gap-3" data-run-routine-approval>
      <p className="text-sm">{change.summary}</p>
      {rows.length > 0 ? (
        <SettingsSection title="Routine">
          {rows.map((row) => (
            <SettingsRow key={row.label} label={row.label} stacked>
              {row.after}
            </SettingsRow>
          ))}
        </SettingsSection>
      ) : null}
    </div>
  );
};

/* ------------------------------------------------------------------------------------------------
 * delete_goal
 * ---------------------------------------------------------------------------------------------- */

type GoalDeletion = {
  goal: { id: string; title: string; bot: string | null };
  triggers: { id: string; kind: string; enabled: boolean }[];
  routines: { id: string; title: string | null; schedule: string }[];
};

function deletionOf(value: unknown): GoalDeletion | null {
  const deletion = object(value);
  const goal = object(deletion?.goal);
  const id = text(goal?.id);
  if (!deletion || !goal || !id) return null;
  return {
    goal: { id, title: text(goal.title) ?? "", bot: botName(goal.bot) },
    triggers: (Array.isArray(deletion.triggers) ? deletion.triggers : [])
      .map(object)
      .flatMap((trigger) =>
        trigger && text(trigger.id)
          ? [
              {
                id: trigger.id as string,
                kind: text(trigger.kind) ?? "webhook",
                enabled: trigger.enabled !== false,
              },
            ]
          : [],
      ),
    routines: (Array.isArray(deletion.routines) ? deletion.routines : [])
      .map(object)
      .flatMap((routine) =>
        routine && text(routine.id)
          ? [
              {
                id: routine.id as string,
                title: text(routine.title),
                schedule: text(routine.schedule) ?? "",
              },
            ]
          : [],
      ),
  };
}

/** A trigger as the goal's Triggers section names it: "Webhook trigger". */
function triggerLabel(kind: string): string {
  const label = (KIND_LABEL as Record<string, string | undefined>)[kind];
  return `${label ?? "Event"} trigger`;
}

/**
 * What goes with a goal: its triggers, each with its Triggers mark, and the schedules that run it,
 * each with the Routines list's clock. Said plainly when nothing else goes.
 */
function GoesWith({
  deletion,
  done,
}: {
  deletion: GoalDeletion;
  /** Gone already: said in the past. */
  done: boolean;
}) {
  const rows: {
    key: string;
    icon: ReactNode;
    title: string;
    detail?: string;
  }[] = [
    ...deletion.triggers.map((trigger) => {
      const Icon =
        (KIND_ICON as Record<string, typeof IconWebhook | undefined>)[
          trigger.kind
        ] ?? IconWebhook;
      return {
        key: trigger.id,
        icon: <Icon aria-hidden className="size-4 text-muted-foreground" />,
        title: triggerLabel(trigger.kind),
        ...(trigger.enabled ? {} : { detail: "Paused" }),
      };
    }),
    ...deletion.routines.map((routine) => ({
      key: routine.id,
      icon: <IconClock aria-hidden className="size-4 text-muted-foreground" />,
      title: routine.title ?? routine.schedule,
      ...(routine.title && routine.schedule
        ? { detail: routine.schedule }
        : {}),
    })),
  ];
  if (rows.length === 0)
    return (
      <p className="text-muted-foreground text-sm" data-goes-with="nothing">
        {done
          ? "It had no triggers or schedules. Its runs went with it."
          : "It has no triggers or schedules. Its runs go with it."}
      </p>
    );
  return (
    <section className="flex flex-col gap-1.5" data-section="Goes with it">
      <h3 className="font-medium text-muted-foreground text-xs">
        {done ? "Deleted with it" : "Goes with it"}
      </h3>
      <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
        {rows.map((row) => (
          <li
            className="flex items-center gap-3 px-3 py-2.5 text-sm"
            data-goes-with={row.key}
            key={row.key}
          >
            {row.icon}
            <span className="min-w-0 flex-1 break-words">{row.title}</span>
            {row.detail ? (
              <span className="shrink-0 text-muted-foreground text-xs">
                {row.detail}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function DeleteGoalCard({
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const deletion = deletionOf(output?.deleted);
  return (
    <SettingsChangeCard
      change={
        deletion && typeof output?.summary === "string"
          ? { summary: output.summary }
          : null
      }
      icon={IconTarget}
      link={{ to: "/routines", label: "Open Routines" }}
      state={state}
      stateLabels={{
        running: "Deleting",
        done: "Deleted",
        refused: "Not deleted",
      }}
      title={deletion?.goal.title || "Delete a goal"}
      {...(reason ? { reason } : {})}
    >
      {deletion && state === "done" ? (
        <GoesWith deletion={deletion} done />
      ) : null}
    </SettingsChangeCard>
  );
}

/**
 * The ask before a goal is deleted: what goes with it. That it can't be undone is the card's caption,
 * the reason the server gives for asking every time.
 */
export const DeleteGoalApproval: SettingsApprovalBody = ({ change }) => {
  const deletion = deletionOf(change.before);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{change.summary}</p>
      {deletion ? <GoesWith deletion={deletion} done={false} /> : null}
    </div>
  );
};

/* ------------------------------------------------------------------------------------------------
 * Check-ins
 * ---------------------------------------------------------------------------------------------- */

type CheckInShown = {
  id: string;
  bot: string | null;
  subject: string;
  focus: string;
  enabled: boolean;
  /** Its Bot's Proactivity paused (nothing it raised got an answer for 14 days): it doesn't run. */
  paused: boolean;
  every: string;
  lastRun: {
    outcome: string;
    why: string | null;
    /** Why OpenBot stopped it, when it did: its outcome is failed then, and it is not a failure. */
    stopReason: string | null;
    /** Set while it is paused at its limit, waiting on the person (LastCheckIn.pausedRunId). */
    pausedRunId: string | null;
  } | null;
};

function checkInOf(value: unknown): CheckInShown | null {
  const checkIn = object(value);
  const id = text(checkIn?.id);
  if (!checkIn || !id) return null;
  const last = object(checkIn.lastRun);
  const bot = botName(checkIn.bot);
  return {
    id,
    bot,
    // Never the Bot's own name again, as its page doesn't (lib/proactive.ts).
    subject: watchedSubject(text(checkIn.subject), bot),
    focus: text(checkIn.focus) ?? "",
    enabled: checkIn.enabled !== false,
    // A server from before it sends no `pause`: not paused, as before.
    paused: object(checkIn.pause) !== null,
    every: text(checkIn.every) ?? "",
    lastRun: last
      ? {
          outcome: text(last.outcome) ?? "",
          why: text(last.why),
          stopReason: text(last.stopReason),
          pausedRunId: text(last.pausedRunId),
        }
      : null,
  };
}

/** A check-in by the words its page is titled with. */
function checkInTitle(checkIn: CheckInShown): string {
  return checkIn.subject || `${checkIn.bot ?? "A Bot"}'s proactivity`;
}

/** How its last check-in went, in the plain words its page uses. */
function lastLine(checkIn: CheckInShown): string | null {
  const last = checkIn.lastRun;
  if (!last) return "Hasn't checked yet.";
  // OpenBot stopped it: said as a stop, with the server's sentence on why.
  if (checkStopped(last))
    return last.why
      ? `${stoppedLabel(last.stopReason)}. ${last.why}`
      : `${stoppedLabel(last.stopReason)}.`;
  // Paused at its limit, it waits on the person's answer in Tasks.
  if (lookWaitsOnYou(last)) return "Waiting for you in Tasks.";
  if (last.why) return last.why;
  if (last.outcome === "succeeded") return "Last check finished.";
  if (last.outcome === "running") return "Checking now.";
  return null;
}

export function ListCheckInsCard({
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const checkIns = (Array.isArray(output?.checkIns) ? output.checkIns : [])
    .map(checkInOf)
    .filter((checkIn): checkIn is CheckInShown => checkIn !== null);
  const allowed = output?.allowed !== false;
  return (
    <SettingsReadCard
      caption={
        checkIns.length === 0
          ? "None of your Bots is proactive about anything yet."
          : `${checkIns.length} ${checkIns.length === 1 ? "proactive check" : "proactive checks"}.`
      }
      icon={IconEye}
      link={{ to: "/routines", label: "Open Routines" }}
      state={state}
      title="Your proactivity"
      {...(reason ? { reason } : {})}
    >
      {!allowed ? (
        <p
          className="flex items-start gap-1.5 text-sm"
          data-blocked
          role="status"
        >
          <IconAlertTriangle
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
          />
          <span>
            Your admin turned off proactivity for you, so none of these runs.
          </span>
        </p>
      ) : null}
      {checkIns.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
          {checkIns.map((checkIn) => {
            const last = lastLine(checkIn);
            return (
              <li data-check-in={checkIn.id} key={checkIn.id}>
                <Link
                  className="flex items-start gap-3 px-3 py-2.5 transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none"
                  params={{ checkInId: checkIn.id }}
                  to="/routines/check-ins/$checkInId"
                >
                  {checkIn.enabled && !checkIn.paused ? (
                    <IconEye
                      aria-hidden
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                    />
                  ) : (
                    <IconPlayerPause
                      aria-hidden
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                    />
                  )}
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="break-words font-medium text-sm">
                      {checkInTitle(checkIn)}
                    </span>
                    <span className="text-muted-foreground text-xs" data-when>
                      {[
                        checkIn.subject ? checkIn.bot : null,
                        checkIn.enabled && !checkIn.paused
                          ? checkIn.every
                          : "Paused",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    {checkIn.focus ? (
                      <span className="line-clamp-2 text-muted-foreground text-xs">
                        {checkIn.focus}
                      </span>
                    ) : null}
                    {last ? (
                      <span
                        className={cn(
                          "text-muted-foreground text-xs",
                          checkStopped(checkIn.lastRun)
                            ? "text-warning"
                            : checkIn.lastRun?.outcome === "failed" &&
                                "text-destructive",
                        )}
                        data-last-check={
                          checkStopped(checkIn.lastRun)
                            ? "stopped"
                            : checkIn.lastRun?.outcome
                        }
                      >
                        {last}
                      </span>
                    ) : null}
                  </span>
                  <IconChevronRight
                    aria-hidden
                    className="size-4 shrink-0 self-center text-muted-foreground"
                  />
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
    </SettingsReadCard>
  );
}

export function UpdateCheckInCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const checkIn = checkInOf(output?.checkIn);
  const change = settingsChangeOf(output);
  const id = checkIn?.id ?? text(args.id);
  return (
    <SettingsChangeCard
      change={change}
      icon={IconEye}
      state={state}
      title={checkIn ? checkInTitle(checkIn) : "Proactive check"}
      {...(reason ? { reason } : {})}
      {...(id && state === "done"
        ? {
            link: {
              to: `/routines/check-ins/${id}`,
              label: "Open proactive check",
            },
          }
        : {})}
    />
  );
}

export function DeleteCheckInCard({
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const checkIn = checkInOf(output?.removed);
  return (
    <SettingsChangeCard
      change={
        checkIn && typeof output?.summary === "string"
          ? { summary: output.summary }
          : null
      }
      icon={IconEye}
      link={{ to: "/routines", label: "Open Routines" }}
      state={state}
      stateLabels={{
        running: "Removing",
        done: "Removed",
        refused: "Not removed",
      }}
      title={checkIn ? checkInTitle(checkIn) : "Remove a proactive check"}
      {...(reason ? { reason } : {})}
    >
      {checkIn && state === "done" ? <CheckInRows checkIn={checkIn} /> : null}
    </SettingsChangeCard>
  );
}

/** A check-in's settings, as its page lists them. */
function CheckInRows({ checkIn }: { checkIn: CheckInShown }) {
  return (
    <SettingsSection title="Proactive check">
      <SettingsRow label="Bot">
        {checkIn.bot ?? <NotSet>A Bot</NotSet>}
      </SettingsRow>
      <SettingsRow label="How often">
        {checkIn.enabled ? checkIn.every : "Paused"}
      </SettingsRow>
      <SettingsRow label="What it looks for" stacked>
        {checkIn.focus || <NotSet>Anything that needs you</NotSet>}
      </SettingsRow>
    </SettingsSection>
  );
}

/** The ask before a check-in is removed: what it is. The caption says it can't be undone. */
export const DeleteCheckInApproval: SettingsApprovalBody = ({ change }) => {
  const before = object(change.before);
  const checkIn = before ? checkInOf({ ...before, lastRun: null }) : null;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{change.summary}</p>
      {checkIn ? <CheckInRows checkIn={checkIn} /> : null}
    </div>
  );
};
