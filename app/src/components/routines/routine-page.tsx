import { scheduleZoneNamed } from "@openbot/shared/scheduled-time";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, type LinkProps, useNavigate } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import {
  IconCalendarTime,
  IconChevronRight,
  IconClock,
  IconHistory,
  IconPencil,
  IconWorld,
} from "@/components/icons";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { WorkRow } from "@/components/licence/work-button";
import { DeleteRow } from "@/components/routines/delete-row";
import { routinesOf } from "@/components/routines/new-routine-page";
import {
  RoutineDetailMissing,
  useDeletedHere,
} from "@/components/routines/routine-detail-missing";
import { MoreRuns } from "@/components/routines/routine-runs";
import { useRoutineRuns } from "@/components/routines/use-routine-runs";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { agentListQueryOptions, agentQueryOptions } from "@/lib/agents/queries";
import { deleteQuestion } from "@/lib/delete-question";
import { stopIfReadOnly, useReadOnly } from "@/lib/licence/read-only";
import { NOT_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { relativeTime } from "@/lib/relative-time";
import { routineDoes } from "@/lib/routines/merged";
import {
  deleteRoutineMutationKey,
  deleteRoutineMutationOptions,
  runRoutineNowMutationOptions,
  setRoutineEnabledMutationOptions,
} from "@/lib/routines/mutations";
import {
  conversationOpens,
  type RoutineRecord,
  type RoutineRunRecord,
  routinesQueryOptions,
} from "@/lib/routines/queries";
import { runSourceLabel } from "@/lib/routines/run-source";
import {
  lastRunLabel,
  type RunTone,
  runStatusWords,
  scheduleWords,
  startsOnEvent,
  viewerTimeZone,
  WHEN_AN_EVENT_ARRIVES,
} from "@/lib/routines/words";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

export {
  lastRunLabel,
  scheduleWords,
  viewerTimeZone,
} from "@/lib/routines/words";

/**
 * When it runs next. Enabled only: the store recomputes nextRunAt on a schedule change or
 * re-enable, so a paused routine's stamp is frozen in the past. A stamp in the past is a firing the
 * sweep has not picked up, and "Next 5 hours ago" is nonsense, so it is said as Due. None while OpenBot
 * is read-only: nothing starts by itself then, whatever the stamp says.
 */
function nextRunWords(
  routine: RoutineRecord,
  readOnly: boolean,
): {
  text: string;
  className?: string;
} {
  if (!routine.enabled) return { text: "Paused" };
  if (readOnly) return { text: NOT_WHILE_READ_ONLY };
  if (startsOnEvent(routine)) return { text: WHEN_AN_EVENT_ARRIVES };
  if (new Date(routine.nextRunAt).getTime() <= Date.now())
    return { text: "Due", className: "text-warning" };
  return { text: relativeTime(routine.nextRunAt) };
}

/** A run's title color, by what its status means (`runStatusWords`). */
const RUN_TONE: Record<RunTone, string> = {
  queued: "",
  running: "",
  success: "text-success",
  failure: "text-destructive",
  attention: "text-warning",
  waiting: "",
};

/**
 * How a run's status reads on its row: a stopped one says why, never Succeeded. Nothing for one a
 * newer server sends that this app doesn't know.
 */
export function runStatusOf(
  status: string,
  stopReason?: RoutineRunRecord["stopReason"],
) {
  const said = runStatusWords(status, stopReason);
  return said ? { text: said.text, className: RUN_TONE[said.tone] } : null;
}

/**
 * Every firing of one routine, newest first, each linking to the conversation it ran in. A run's
 * reason, a skipped one's included, is the server's own words under it; nothing is inferred from a
 * status. The newest page, read again when the server says a run started or ended, so the one Run now
 * started appears without a reload; older runs on Show more.
 */
function RoutineRuns({ routine }: { routine: RoutineRecord }) {
  const runs = useRoutineRuns(routine.id);
  return (
    <PageSection title="Runs">
      {runs.isPending ? (
        <LoadingRows className="mt-4" label="Loading its runs" rows={2} />
      ) : runs.error ? (
        <div className="mt-4 flex flex-wrap items-center gap-3" role="alert">
          <p className="text-destructive text-sm">
            {loadFailure(runs.error, "Couldn't load its runs. Try again.")}
          </p>
          <Button
            disabled={runs.isFetching}
            onClick={() => runs.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            Retry
          </Button>
        </div>
      ) : runs.data.length ? (
        <PageRows>
          {runs.data.map((run, index) => {
            const status = runStatusOf(run.status, run.stopReason);
            return (
              <Fragment key={run.id}>
                {index > 0 ? <Separator /> : null}
                <Item data-run-status={run.status} size="sm">
                  <ItemContent>
                    {status ? (
                      <ItemTitle className={status.className}>
                        {status.text}
                      </ItemTitle>
                    ) : null}
                    <ItemDescription>
                      {runSourceLabel(run.source)} ·{" "}
                      {relativeTime(run.startedAt)}
                    </ItemDescription>
                    {run.error ? (
                      <ItemDescription className="line-clamp-none">
                        {run.error}
                      </ItemDescription>
                    ) : null}
                  </ItemContent>
                  {conversationOpens(routine) ? (
                    <ItemActions>
                      <Link
                        className="text-sm underline"
                        params={{ channelId: routine.conversation.id }}
                        to="/channel/$channelId"
                      >
                        Open conversation
                      </Link>
                    </ItemActions>
                  ) : null}
                </Item>
              </Fragment>
            );
          })}
        </PageRows>
      ) : (
        <p className="mt-4 text-muted-foreground text-sm">No runs yet.</p>
      )}
      <MoreRuns runs={runs} />
    </PageSection>
  );
}

/**
 * A scheduled routine's page at `/routines/schedules/$routineId`, reached from its row on a
 * Routines list, as a goal's and a check-in's are. It was a dialog over the list.
 *
 * Read from the routines list rather than a read of its own, so the row and the page are the same
 * record. `agentId` is the Bot whose Routines page it came from, for the back link.
 */
export function RoutineRoutePage({
  routineId,
  agentId,
}: {
  routineId: string;
  agentId?: string;
}) {
  const routines = useQuery(routinesQueryOptions());
  const bots = useQuery(agentListQueryOptions());
  const hidden = useQuery(agentListQueryOptions(true));
  const deleted = useDeletedHere<string>(
    deleteRoutineMutationKey,
    (id) => id === routineId,
  );
  const back = routinesOf(agentId);
  const routine = routines.data?.routines.find((row) => row.id === routineId);
  // A routine outlives hiding its Bot, so a hidden Bot still names it.
  const listed = [...(bots.data ?? []), ...(hidden.data ?? [])].find(
    (bot) => bot.id === routine?.botId,
  )?.name;
  // A Bot neither list has is read on its own, so the page still says its real name.
  const alone = useQuery({
    ...agentQueryOptions(routine?.botId ?? ""),
    enabled:
      routine !== undefined &&
      agentId === undefined &&
      bots.isSuccess &&
      hidden.isSuccess &&
      listed === undefined,
    retry: false,
  });
  if (!routine)
    return (
      <RoutineDetailMissing
        back={back}
        deleted={deleted}
        icon={IconCalendarTime}
        kind="routine"
        read={routines}
      />
    );
  const botName = listed ?? alone.data?.name;
  return (
    <RoutinePage
      agentId={agentId}
      back={back}
      bot={
        agentId === undefined
          ? { id: routine.botId, name: botName ?? "A Bot" }
          : undefined
      }
      key={routine.id}
      routine={routine}
    />
  );
}

/**
 * Everything about one scheduled routine: switched, run, changed, read back and deleted, each the
 * same write it always was. Edit, the page's one verb, sits on the title's line and opens the
 * fields New routine asks for on a screen of their own. What it does comes first, then the actions:
 * the switch takes effect when switched, Run now does real work, then where it posts, and Delete,
 * the last row of the actions, asks first, then returns to the list. Its details and runs follow.
 */
export function RoutinePage({
  routine,
  bot,
  back,
  agentId,
}: {
  routine: RoutineRecord;
  /** The Bot it belongs to, from the every-Bot list. Absent from the Bot's own list. */
  bot?: { id: string; name: string };
  /** The Routines list it came from. */
  back: LinkProps;
  /** The Bot whose Routines page it came from, carried to Edit so its way back still returns there. */
  agentId?: string;
}) {
  const navigate = useNavigate();
  const setEnabled = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const runNow = useMutation(runRoutineNowMutationOptions(queryClient));
  const remove = useMutation(deleteRoutineMutationOptions(queryClient));
  const [confirming, setConfirming] = useState(false);
  const lastRun = lastRunLabel(routine.lastRun);
  const readOnly = useReadOnly();
  const next = nextRunWords(routine, readOnly);
  const does = routineDoes(routine);
  // What the page's heading and the Routines list call it.
  const named = routine.title ?? does;
  // The zone only where this device keeps another clock, as a person reads it: the schedule's words
  // already say the time (shared/scheduled-time.ts).
  const otherZone = scheduleZoneNamed({
    zone: routine.timezone,
    device: viewerTimeZone(),
  });
  const facts = [
    {
      key: "schedule",
      icon: IconCalendarTime,
      label: "Schedule",
      value: routine.schedule,
    },
    otherZone
      ? {
          key: "zone",
          icon: IconWorld,
          label: "Time zone",
          value: otherZone,
        }
      : null,
    {
      key: "next",
      icon: IconClock,
      label: "Next run",
      value: next.text,
      className: next.className,
    },
    {
      key: "last",
      icon: IconHistory,
      label: "Last run",
      value: lastRun.text,
      className: lastRun.className,
    },
  ].filter((fact) => fact !== null);
  return (
    <PageShell
      action={
        // More than one value, so a screen of its own: the same fields New routine asks for.
        <Button
          aria-label="Edit routine"
          className="shrink-0"
          render={
            <Link
              params={{ routineId: routine.id }}
              search={agentId ? { agentId } : {}}
              to="/routines/schedules/$routineId/edit"
            />
          }
          size="lg"
          variant="outline"
        >
          <IconPencil />
          Edit
        </Button>
      }
      backButton={{ label: "Routines", linkProps: back }}
      description={
        routine.enabled
          ? scheduleWords(routine)
          : "Paused. Nothing starts it until you turn it on."
      }
      title={named}
    >
      {/* What it does, word for word: New routine's What to do. */}
      <PageSection title="What it does">
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemDescription className="line-clamp-none whitespace-pre-wrap break-words">
                {does}
              </ItemDescription>
            </ItemContent>
          </Item>
        </PageRows>
      </PageSection>

      {/* What can be done to it now. The page title names it, so this section has no heading. */}
      <PageSection>
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemTitle>On</ItemTitle>
              <ItemDescription>
                {routine.enabled && readOnly
                  ? "On, but it doesn't run while OpenBot is read-only."
                  : startsOnEvent(routine)
                    ? routine.enabled
                      ? "It runs when its event arrives."
                      : "Paused. It won't run when its event arrives."
                    : routine.enabled
                      ? "It runs on its schedule."
                      : "Paused. It won't run on its schedule."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {/* Binary and immediate: it takes effect when switched, there is no save. */}
              <Switch
                aria-label={`Turn on the routine scheduled ${routine.schedule}`}
                checked={routine.enabled}
                disabled={setEnabled.isPending}
                onCheckedChange={(enabled) => {
                  // Turning it off is always open; on, it would start work that can't run.
                  if (enabled && stopIfReadOnly()) return;
                  setEnabled.mutate({ id: routine.id, enabled });
                }}
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item
            render={
              <WorkRow
                aria-label={`Run the routine scheduled ${routine.schedule} now`}
                disabled={!routine.enabled || runNow.isPending}
                onClick={() => {
                  // Bots can't run until a card is added: the dialog says why, in place of a run.
                  if (stopIfNeedsCard()) return;
                  runNow.mutate(routine.id);
                }}
                type="button"
              />
            }
            size="sm"
          >
            <ItemContent>
              <ItemTitle>
                {runNow.isPending ? "Starting…" : "Run now"}
              </ItemTitle>
              <ItemDescription>
                {routine.enabled
                  ? "Runs it now, for real. The Bot does the work and posts in the conversation."
                  : "This routine is paused. Turn it on first."}
              </ItemDescription>
            </ItemContent>
          </Item>
          <Separator />
          {routine.conversation.gone ? (
            <Item size="sm">
              <ItemContent>
                <ItemTitle className="text-destructive">
                  Conversation deleted
                </ItemTitle>
                <ItemDescription>
                  The conversation it posts in was deleted.
                </ItemDescription>
              </ItemContent>
            </Item>
          ) : !conversationOpens(routine) ? (
            // A routine an import brought: no conversation is made until it has something to say.
            <Item size="sm">
              <ItemContent>
                <ItemTitle>No conversation yet</ItemTitle>
                <ItemDescription>
                  Its first run posts in your conversation with this Bot, and
                  starts one if you have none.
                </ItemDescription>
              </ItemContent>
            </Item>
          ) : (
            <Item
              render={
                <Link
                  params={{ channelId: routine.conversation.id }}
                  to="/channel/$channelId"
                />
              }
              size="sm"
            >
              <ItemContent>
                <ItemTitle>Open conversation</ItemTitle>
                <ItemDescription>
                  {routine.conversation.title ?? "Untitled conversation"}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          )}
          {bot ? (
            <>
              <Separator />
              <Item
                render={
                  <Link
                    params={{ agentId: bot.id }}
                    to="/bots/$agentId/routines"
                  />
                }
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>{bot.name}</ItemTitle>
                  <ItemDescription>
                    See this Bot's other routines.
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </>
          ) : null}
          <Separator />
          <DeleteRow
            description="It stops for good."
            label={`Delete the routine scheduled ${routine.schedule}`}
            onClick={() => {
              remove.reset();
              setConfirming(true);
            }}
            title="Delete routine"
          />
        </PageRows>
        {setEnabled.error || runNow.error ? (
          <p className="mt-3 text-destructive text-sm" role="alert">
            {failureSaid(setEnabled.error ?? runNow.error)}
          </p>
        ) : null}
        {/* The press is answered here, as the check-in page answers its own Run now: it started, and
            where to watch it. */}
        {runNow.isSuccess ? (
          <p className="mt-3 text-sm" role="status">
            {!conversationOpens(routine) ? (
              "Started. It shows under Runs."
            ) : (
              <>
                Started. The Bot posts in the conversation as it works.{" "}
                <Link
                  className="underline"
                  params={{ channelId: routine.conversation.id }}
                  to="/channel/$channelId"
                >
                  Open conversation
                </Link>
              </>
            )}
          </p>
        ) : null}
      </PageSection>

      <PageSection title="Details">
        <PageRows>
          {facts.map(({ key, label, value, className }, index) => (
            <Fragment key={key}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{label}</ItemTitle>
                </ItemContent>
                <ItemActions className={cn("text-sm", className)}>
                  {value}
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      </PageSection>

      <RoutineRuns routine={routine} />

      {/* It names the routine as its heading and its row do, never its schedule, which two can share. */}
      <Dialog onOpenChange={setConfirming} open={confirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {deleteQuestion(named, "Delete this routine?")}
            </DialogTitle>
            <DialogDescription>
              This routine stops for good. You can't undo this.
            </DialogDescription>
          </DialogHeader>
          {remove.error ? (
            <DialogBody className="mt-4">
              <p className="text-destructive text-sm" role="alert">
                {failureSaid(
                  remove.error,
                  "Couldn't delete the routine. Try again.",
                )}
              </p>
            </DialogBody>
          ) : null}
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setConfirming(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(routine.id, {
                  // Usually the route has gone back already, on the list without it. This is
                  // for a list that couldn't be read again.
                  onSuccess: () => navigate({ ...back, replace: true }),
                })
              }
              size="sm"
              type="button"
              variant="destructive"
            >
              {remove.isPending ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
