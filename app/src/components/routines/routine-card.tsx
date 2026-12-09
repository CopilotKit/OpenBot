import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AnimatePresence } from "motion/react";
import { useId, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconHistory, IconPlayerPlay, IconTrash } from "@/components/icons";
import { PageRows } from "@/components/layout/page-shell";
import { KIND_LABEL } from "@/components/responsibilities/triggers";
import { useGoalTriggers } from "@/components/responsibilities/use-goal-reads";
import {
  pausedWhen,
  RoutineSwitch,
  RowIcon,
  RowLink,
  stoppedBy,
  useRoutineSwitch,
} from "@/components/routines/routine-row";
import { Unfold } from "@/components/routines/unfold";
import {
  blockedLabel,
  type ProactivityOff,
  useProactivityOff,
} from "@/components/suggestions/proactive-panel";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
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
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { agentQueryOptions } from "@/lib/agents/queries";
import { deleteQuestion } from "@/lib/delete-question";
import { failureSaid } from "@/lib/load-failure";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { changeProactiveSettingMutationOptions } from "@/lib/proactive";
import {
  deleteResponsibilityMutationOptions,
  responsibilityActionMutationOptions,
} from "@/lib/responsibilities";
import {
  type ChipTone,
  isOff,
  type RowBot,
  rowChips,
  rowName,
} from "@/lib/routines/by-bot";
import { describeEvent } from "@/lib/routines/events";
import {
  goalStarts,
  intervalLabel,
  type MergedRoutine,
  routineDoes,
} from "@/lib/routines/merged";
import {
  deleteRoutineMutationOptions,
  runRoutineNowMutationOptions,
} from "@/lib/routines/mutations";
import { conversationOpens } from "@/lib/routines/queries";
import { goalDeleteWords, scheduleWords } from "@/lib/routines/words";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * A routine's card on the Routines pages (every Bot's, and one Bot's own): what it is and when it
 * runs, what it does, its facts as chips (its Bot, its conversation, its last and next run), and
 * what can be done to it right there: Run now, History, Delete, and its switch. Each does the same
 * write its own page does, and Delete asks the same question first.
 *
 * Its rows are `Item`s in `PageRows`, so they take the list's look: a card each, on a design with
 * card rows. The Bot's page summary keeps the compact row (`RoutineRow`).
 */

/** A chip's Badge, by how loudly it speaks. */
const CHIP_VARIANT: Record<
  ChipTone,
  "secondary" | "in-progress" | "warning" | "muted"
> = {
  normal: "secondary",
  running: "in-progress",
  warning: "warning",
  muted: "muted",
};

/**
 * The words a chip says, cut to the card's width: a chip is one line, and a long conversation title
 * or a goal's progress would push the card wider than the page.
 */
const CHIP_CLASS = "min-w-0 max-w-full shrink";

/**
 * The line under a card's name: when it runs, with what stops it first (paused, completed, or
 * proactivity turned off for all the person's Bots). How its last run went and when it runs next are
 * its chips.
 */
export function cardWhen(
  row: MergedRoutine,
  starts: string | null,
  off: ProactivityOff,
): string {
  const when =
    row.kind === "routine"
      ? scheduleWords(row.routine)
      : row.kind === "check-in"
        ? `Checks ${intervalLabel(row.checkIn.intervalMinutes).toLowerCase()}`
        : starts;
  if (isOff(row)) {
    const state =
      row.kind === "goal" && row.goal.status === "completed"
        ? "Completed"
        : "Paused";
    const later = state === "Paused" ? pausedWhen(row) : null;
    return later ? `${state} · ${later}` : state;
  }
  const stopped = stoppedBy(row, off) ? blockedLabel(off) : null;
  return [stopped, when].filter(Boolean).join(" · ");
}

/**
 * What it does, in the person's own words, where the name doesn't already say it: a routine's
 * instruction, a goal's, what a check-in looks for.
 */
function cardDoes(row: MergedRoutine, name: string): string | null {
  const does =
    row.kind === "routine"
      ? routineDoes(row.routine)
      : row.kind === "goal"
        ? row.goal.instruction
        : row.checkIn.focus;
  const said = does.trim();
  return said && said !== name ? said : null;
}

/**
 * Run now, as the row's own page runs it: a routine's run, a goal's run, a check-in's look. Bots
 * can't run until a card is added; the dialog says why, in place of a run.
 */
function useRunNow(row: MergedRoutine) {
  const routine = useMutation(runRoutineNowMutationOptions(queryClient));
  const goal = useMutation(responsibilityActionMutationOptions(queryClient));
  const checkIn = useMutation(
    changeProactiveSettingMutationOptions(queryClient),
  );
  const start = () => {
    routine.reset();
    goal.reset();
    checkIn.reset();
    if (stopIfNeedsCard()) return;
    switch (row.kind) {
      case "routine":
        routine.mutate(row.routine.id);
        return;
      case "goal":
        goal.mutate({ id: row.goal.id, action: "run" });
        return;
      case "check-in":
        checkIn.mutate({ setting: row.checkIn, change: { kind: "run" } });
        return;
    }
  };
  const answer = checkIn.data;
  const started =
    routine.isSuccess || goal.isSuccess
      ? row.kind === "routine" && !conversationOpens(row.routine)
        ? "Started. It shows under History."
        : "Started. The Bot posts in the conversation as it works."
      : checkIn.isSuccess
        ? answer?.queued
          ? "Queued. It looks within a minute."
          : (answer?.why ?? "Skipped.")
        : null;
  return {
    pending: routine.isPending || goal.isPending || checkIn.isPending,
    started,
    error: routine.error ?? goal.error ?? checkIn.error,
    start,
  };
}

/** Whether Run now can run it: switched on, and for a check-in, proactivity on for the person. */
function canRun(row: MergedRoutine, off: ProactivityOff): boolean {
  switch (row.kind) {
    case "routine":
      return row.routine.enabled;
    case "goal":
      return row.goal.status === "active";
    case "check-in":
      return row.checkIn.enabled && off === null;
  }
}

/**
 * Delete, asked first, as the row's own page asks: the same question, the same words, the same
 * write. A check-in is removed, as its page says. Once it is gone its card folds away.
 */
function DeleteDialog({
  row,
  name,
  botName,
  open,
  onOpenChange,
}: {
  row: MergedRoutine;
  name: string;
  botName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const routine = useMutation(deleteRoutineMutationOptions(queryClient));
  const goal = useMutation(deleteResponsibilityMutationOptions(queryClient));
  const checkIn = useMutation(
    changeProactiveSettingMutationOptions(queryClient),
  );
  const pending = routine.isPending || goal.isPending || checkIn.isPending;
  const error = routine.error ?? goal.error ?? checkIn.error;
  const done = { onSuccess: () => onOpenChange(false) };
  const words =
    row.kind === "routine"
      ? {
          title: deleteQuestion(name, "Delete this routine?"),
          body: "This routine stops for good.",
          verb: "Delete",
          going: "Deleting…",
        }
      : row.kind === "goal"
        ? {
            title: deleteQuestion(name, "Delete this goal?"),
            body: goalDeleteWords(row.routines),
            verb: "Delete",
            going: "Deleting…",
          }
        : {
            title: "Remove this proactive check?",
            body: `${botName} stops looking at this for good.`,
            verb: "Remove",
            going: "Removing…",
          };
  const remove = () => {
    switch (row.kind) {
      case "routine":
        routine.mutate(row.routine.id, done);
        return;
      case "goal":
        goal.mutate(row.goal.id, done);
        return;
      case "check-in":
        checkIn.mutate(
          { setting: row.checkIn, change: { kind: "remove" } },
          done,
        );
        return;
    }
  };
  return (
    <Dialog
      onOpenChange={(next) => {
        if (next) {
          routine.reset();
          goal.reset();
          checkIn.reset();
        }
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{words.title}</DialogTitle>
          <DialogDescription>
            {words.body} You can't undo this.
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <DialogBody className="mt-4">
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(error)}
            </p>
          </DialogBody>
        ) : null}
        <DialogFooter className="mt-4">
          <Button
            onClick={() => onOpenChange(false)}
            size="sm"
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
          <Button
            disabled={pending}
            onClick={remove}
            size="sm"
            type="button"
            variant="destructive"
          >
            {pending ? words.going : words.verb}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The name a card's Bot chip says. A Bot no list has (one shared with you, or not listed for this
 * person) is read on its own, so its chip says its real name; "A Bot" only while that read is on
 * its way or when it fails, as for a Bot that was deleted.
 */
function useBotName(bot: RowBot): string {
  const read = useQuery({
    ...agentQueryOptions(bot.id),
    enabled: !bot.known,
    retry: false,
  });
  return bot.known ? bot.name : (read.data?.name ?? bot.name);
}

/** The card's first chip: its Bot, with its orb, opening that Bot's own Routines page. */
function BotChip({ bot, on }: { bot: RowBot; on: boolean }) {
  const name = useBotName(bot);
  const face = (
    // The chip's words name the Bot; the orb beside them is its face, not a second name.
    <span aria-hidden className="flex" data-icon="inline-start">
      <BotOrb name={name} seed={bot.seed} size={16} />
    </span>
  );
  const variant = on ? "secondary" : "muted";
  // A Bot no list knows has no Routines page of its own to open.
  return bot.known ? (
    <Badge
      className={cn(CHIP_CLASS, "has-data-[icon=inline-start]:pl-0.5")}
      render={
        <Link params={{ agentId: bot.id }} to="/bots/$agentId/routines" />
      }
      variant={variant}
    >
      {face}
      <span className="truncate">{name}</span>
    </Badge>
  ) : (
    <Badge
      className={cn(CHIP_CLASS, "has-data-[icon=inline-start]:pl-0.5")}
      variant={variant}
    >
      {face}
      <span className="truncate">{name}</span>
    </Badge>
  );
}

function CardBody({
  row,
  starts,
  bot,
  botName,
  agentId,
}: {
  row: MergedRoutine;
  starts: string | null;
  /** Its Bot's chip, on the every-Bot list. Absent on one Bot's own page. */
  bot?: RowBot;
  /** Its Bot's name, for the words a check-in's Remove asks with. */
  botName: string;
  /** The Bot whose own Routines page this is, so the pages it opens return there. */
  agentId?: string;
}) {
  const control = useRoutineSwitch(row);
  const off = useProactivityOff();
  const run = useRunNow(row);
  const [deleting, setDeleting] = useState(false);
  const titleId = useId();
  const locked = row.kind === "check-in" && off === "admin";
  const on = control.on && !locked;
  const name = rowName(row);
  const when = cardWhen(row, starts, off);
  const does = cardDoes(row, name);
  // While proactivity is off for the person, a check-in's chips are as quiet as a paused one's.
  const chips = rowChips(row, on && !stoppedBy(row, off));
  const quiet = !on || stoppedBy(row, off);
  const completed = row.kind === "goal" && row.goal.status === "completed";
  return (
    <Item
      aria-labelledby={titleId}
      /*
       * Three columns: the tile, the words, the switch. Its chips and actions are a row of their own
       * under the words, lined up with them; on a phone that row takes the card's whole width, so
       * Run now, History and Delete stay on one line beside a long name and a switch.
       */
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start"
      data-routine-state={on ? "on" : "paused"}
      role="group"
      size="sm"
    >
      {/* The tile stays by the name, at the card's top, however tall the card grows. */}
      <ItemMedia
        className="self-start group-data-[variant=card]/item:self-start"
        variant="icon"
      >
        <RowIcon off={off} row={row} />
      </ItemMedia>
      {/* Its name and lines sit 4px apart, as the design's routine card draws them, card or not. */}
      <ItemContent className="min-w-0 gap-1 group-data-[variant=card]/item:gap-1">
        <ItemTitle className="block w-auto truncate" id={titleId} title={name}>
          <RowLink
            agentId={agentId}
            className="rounded-md outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring"
            row={row}
          >
            {name}
          </RowLink>
        </ItemTitle>
        {when ? (
          <ItemDescription className="line-clamp-1">{when}</ItemDescription>
        ) : null}
        {does ? (
          <ItemDescription className="line-clamp-1" title={does}>
            {does}
          </ItemDescription>
        ) : null}
        {control.failure ? (
          <ItemDescription className="text-destructive" role="alert">
            {control.failure}
          </ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions className="self-start">
        <RoutineSwitch control={control} locked={locked} row={row} />
      </ItemActions>
      <ItemFooter className="col-span-full flex-col items-stretch justify-start gap-5 sm:col-start-2">
        <div className="flex min-w-0 flex-wrap gap-1">
          {bot ? <BotChip bot={bot} on={!quiet} /> : null}
          {chips.map((chip) =>
            chip.conversation ? (
              <Badge
                className={CHIP_CLASS}
                key={chip.key}
                render={
                  <Link
                    params={{ channelId: chip.conversation }}
                    to="/channel/$channelId"
                  />
                }
                variant={CHIP_VARIANT[chip.tone]}
              >
                <span className="truncate">{chip.text}</span>
              </Badge>
            ) : (
              <Badge
                className={CHIP_CLASS}
                data-tone={chip.tone}
                key={chip.key}
                variant={CHIP_VARIANT[chip.tone]}
              >
                <span className="truncate">{chip.text}</span>
              </Badge>
            ),
          )}
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {completed ? null : (
              <Button
                aria-label={`${run.pending ? "Starting…" : "Run now"}: ${name}`}
                disabled={!canRun(row, off) || run.pending}
                onClick={run.start}
                size="sm"
                type="button"
                variant="secondary"
              >
                <IconPlayerPlay data-icon="inline-start" />
                {run.pending ? "Starting…" : "Run now"}
              </Button>
            )}
            {/* A check-in keeps no runs to read back: its page says how its last look went. */}
            {row.kind === "check-in" ? null : (
              // A link that looks like the buttons beside it: it opens a page.
              <RowLink
                agentId={agentId}
                aria-label={`History: ${name}`}
                className={buttonVariants({ size: "sm", variant: "ghost" })}
                hash="runs"
                row={row}
              >
                <IconHistory data-icon="inline-start" />
                History
              </RowLink>
            )}
            <Button
              aria-label={`${row.kind === "check-in" ? "Remove" : "Delete"}: ${name}`}
              onClick={() => setDeleting(true)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <IconTrash data-icon="inline-start" />
              {row.kind === "check-in" ? "Remove" : "Delete"}
            </Button>
          </div>
          {run.error ? (
            <p className="text-destructive text-xs" role="alert">
              {failureSaid(run.error)}
            </p>
          ) : run.started ? (
            <p className="text-muted-foreground text-xs" role="status">
              {run.started}
            </p>
          ) : null}
        </div>
      </ItemFooter>
      <DeleteDialog
        botName={botName}
        name={name}
        onOpenChange={setDeleting}
        open={deleting}
        row={row}
      />
    </Item>
  );
}

/** A goal's card: its own component, so only an active goal reads its triggers, its starts. */
function GoalCard({
  row,
  ...card
}: {
  row: Extract<MergedRoutine, { kind: "goal" }>;
  bot?: RowBot;
  botName: string;
  agentId?: string;
}) {
  const triggers = useGoalTriggers(row.goal.id, {
    enabled: row.goal.status === "active",
  });
  const starts = goalStarts(
    row.goal,
    triggers.data
      ?.filter((trigger) => trigger.enabled)
      .map((trigger) => `${KIND_LABEL[trigger.kind]} trigger`),
    row.routines,
    describeEvent,
  );
  return <CardBody row={row} starts={starts} {...card} />;
}

/** One routine, goal or check-in, as a card. */
export function RoutineCard(props: {
  row: MergedRoutine;
  bot?: RowBot;
  botName: string;
  agentId?: string;
}) {
  const { row, ...card } = props;
  return row.kind === "goal" ? (
    <GoalCard row={row} {...card} />
  ) : (
    <CardBody row={row} starts={null} {...card} />
  );
}

/**
 * A list of routine cards. A routine made or removed while the page is open opens or folds; the
 * rest just appear.
 */
export function RoutineCards({
  cards,
  agentId,
}: {
  cards: { row: MergedRoutine; bot?: RowBot; botName: string }[];
  agentId?: string;
}) {
  return (
    <PageRows>
      <AnimatePresence initial={false}>
        {cards.map(({ row, bot, botName }, index) => (
          <Unfold key={`${row.kind}:${row.id}`}>
            {index > 0 ? <Separator /> : null}
            <RoutineCard
              agentId={agentId}
              bot={bot}
              botName={botName}
              row={row}
            />
          </Unfold>
        ))}
      </AnimatePresence>
    </PageRows>
  );
}
