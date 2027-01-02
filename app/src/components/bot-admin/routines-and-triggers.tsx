import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useId, useState } from "react";
import { OnlyIfCode, OnlyIfMenu } from "@/components/bot-admin/only-if-menu";
import {
  PostsInMenu,
  TestRoutineButton,
} from "@/components/bot-admin/routine-controls";
import { RoutineEventPicker } from "@/components/bot-admin/routine-event-picker";
import {
  DraftNote,
  RoutineTestResult,
} from "@/components/bot-admin/routine-test-result";
import {
  IconBolt,
  IconChevronDown,
  IconClock,
  IconEye,
  IconPlayerPause,
  IconRepeat,
  IconTarget,
  IconWebhook,
} from "@/components/icons";
import { PageEmpty, PageRows } from "@/components/layout/page-parts";
import {
  Chip,
  MoreRuns,
  runStatusOf,
} from "@/components/routines/routine-runs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { Switch } from "@/components/ui/switch";
import type { BotRoutineItemKind } from "@/lib/api/generated/model";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { subjectWords } from "@/lib/bot-admin/viewer-words";
import {
  draftBotRoutineMutationOptions,
  setBotRoutineOnMutationOptions,
} from "@/lib/bot-routines/mutations";
import {
  type BotRoutineDetailRecord,
  type BotRoutineRecord,
  botRoutineDetailQueryOptions,
  botRoutineRunsQueryOptions,
  botRoutinesQueryOptions,
  botRoutineTestQueryOptions,
  requestKind,
} from "@/lib/bot-routines/queries";
import {
  destinationWords,
  draftNoteOf,
  eventWhenWords,
  NOT_ROUTINE,
  RUNS_AS_BOT,
  withEventWhen,
} from "@/lib/bot-routines/test-words";
import {
  eventPhrase,
  kindLabel,
  lastRunNeedsLook,
  postsInWords,
  runWords,
  setUpByWords,
  startsFromApp,
  startsOnEvent,
  statusLine,
  summary,
} from "@/lib/bot-routines/words";
import { useReadOnly } from "@/lib/licence/read-only";
import { failureSaid } from "@/lib/load-failure";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * Bot Admin's list of everything that starts one Bot on its own: its routines, goals, proactive
 * checks, goal triggers and event wake-ups, whoever set each up, with the author named. Each row
 * says what it does in one sentence and where it stands in one line, switches on and off at once,
 * and opens to its details and its run history.
 *
 * Where Bot Admin is on, a box at the top drafts a routine from a description, paused; a routine
 * opens to what it does, which Bot it runs as and where it posts (with Change); and Test runs it now,
 * as you, after a warning that its writes to apps are real unless simulated, with the result shown
 * only to you. Switching it on is its switch.
 *
 * Drawn inside the Bot page's Routines & triggers tab, which only shows where Bot Admin is on.
 */
export function BotRoutinesAndTriggers({ botId }: { botId: string }) {
  // Drafting, Test and where a routine posts are Bot Admin's, drawn only once the server says it
  // offers Bot Admin here (closed while unsure).
  const botAdmin = useBotAdmin();
  const [drafted, setDrafted] = useState<string | null>(null);
  return (
    <>
      {botAdmin ? (
        <div className="flex flex-wrap items-start gap-2">
          <RoutineComposer botId={botId} onDrafted={setDrafted} />
          <RoutineEventPicker botId={botId} onMade={setDrafted} />
        </div>
      ) : null}
      <RoutineList botAdmin={botAdmin} botId={botId} drafted={drafted} />
    </>
  );
}

function RoutineList({
  botId,
  botAdmin,
  drafted,
}: {
  botId: string;
  botAdmin: boolean;
  drafted: string | null;
}) {
  const items = useQuery(botRoutinesQueryOptions(botId));
  const me = useQuery(currentUserQueryOptions());
  // Pending renders nothing: "Nothing yet" would otherwise flash for the read.
  if (items.isPending) return null;
  if (items.error)
    return (
      <p className="text-destructive text-sm" role="alert">
        {failureSaid(items.error)}
      </p>
    );
  if (items.data.length === 0)
    return (
      <PageEmpty icon={IconRepeat} title="Nothing yet">
        {botAdmin
          ? "Describe a routine or trigger above in plain words, or start one from a connector under More triggers."
          : "Routines and triggers anyone sets up for this Bot show here."}
      </PageEmpty>
    );
  return (
    <PageRows>
      {items.data.map((item, index) => (
        <div key={`${item.kind}:${item.id}`}>
          {index > 0 ? <Separator /> : null}
          <RoutineOrTriggerRow
            botAdmin={botAdmin}
            botId={botId}
            // A routine just drafted opens at once, so its Test is right there.
            initiallyOpen={item.kind === "routine" && item.id === drafted}
            item={item}
            viewerId={me.data?.id}
          />
        </div>
      ))}
    </PageRows>
  );
}

/**
 * The box at the top: describe a routine in plain words, and the Bot drafts it, paused. Nothing is
 * made from a description that leaves out what a routine needs, or isn't one: the answer says what to
 * change, under the box, and the words stay to be fixed.
 */
export function RoutineComposer({
  botId,
  onDrafted,
}: {
  botId: string;
  onDrafted: (routineId: string) => void;
}) {
  const [description, setDescription] = useState("");
  const draft = useMutation(draftBotRoutineMutationOptions(queryClient));
  const inputId = useId();
  const saidId = useId();
  const reading = draft.data;
  const said = draft.error
    ? failureSaid(draft.error)
    : !reading || reading.outcome === "drafted"
      ? null
      : reading.outcome === "notRoutine"
        ? NOT_ROUTINE
        : (reading.detail ?? NOT_ROUTINE);
  return (
    <form
      className="flex min-w-0 flex-1 basis-72 flex-col gap-2"
      data-routine-composer=""
      onSubmit={(event) => {
        event.preventDefault();
        const words = description.trim();
        if (!words || draft.isPending) return;
        draft.mutate(
          { botId, description: words },
          {
            onSuccess: (answer) => {
              if (answer.outcome !== "drafted" || !answer.routine) return;
              setDescription("");
              onDrafted(answer.routine.item.id);
            },
          },
        );
      }}
    >
      <div className="flex gap-2">
        <label className="sr-only" htmlFor={inputId}>
          Describe a routine or trigger
        </label>
        <Input
          aria-describedby={said ? saidId : undefined}
          aria-invalid={said ? true : undefined}
          className="min-w-0 flex-1"
          disabled={draft.isPending}
          id={inputId}
          maxLength={2000}
          onChange={(event) => {
            setDescription(event.target.value);
            if (draft.data || draft.error) draft.reset();
          }}
          placeholder="Describe it, e.g. Every weekday at 9, summarize deals that changed overnight"
          value={description}
        />
        <Button disabled={draft.isPending || !description.trim()} type="submit">
          {draft.isPending ? "Creating…" : "Create"}
        </Button>
      </div>
      {said ? (
        <p
          className="text-muted-foreground text-sm"
          data-draft-outcome={draft.error ? "error" : reading?.outcome}
          id={saidId}
          role="alert"
        >
          {said}
        </p>
      ) : null}
    </form>
  );
}

export function KindIcon({ item }: { item: BotRoutineRecord }) {
  if (item.state === "paused") return <IconPlayerPause />;
  switch (item.kind) {
    case "goal":
      return <IconTarget />;
    case "check_in":
      return <IconEye />;
    case "trigger":
    case "event_wake_up":
      return item.source?.id === "webhook" ? <IconWebhook /> : <IconBolt />;
    default:
      // A routine an app event starts listens, as a trigger does.
      return startsFromApp(item) ? <IconBolt /> : <IconClock />;
  }
}

/**
 * The switch: on is running, off is paused. The words say what a press does ("Pause Weekly
 * digest", "Turn on Weekly digest"), as the prototype's do. A completed goal has none, since nothing
 * turns it back on, and neither has an item of a kind this app can't ask about.
 */
export function useSwitch(botId: string, item: BotRoutineRecord) {
  const change = useMutation(setBotRoutineOnMutationOptions(queryClient));
  const kind = requestKind(item);
  const [wanted, setWanted] = useState(item.state === "on");
  const on = change.isPending ? wanted : item.state === "on";
  return {
    kind,
    on,
    pending: change.isPending,
    failure: change.error,
    shown: kind !== null && (item.state !== "completed" || item.canResume),
    toggle: (next: boolean) => {
      if (!kind) return;
      change.reset();
      setWanted(next);
      change.mutate({ botId, kind, itemId: item.id, on: next });
    },
  };
}

function RoutineOrTriggerRow({
  botId,
  botAdmin,
  initiallyOpen,
  item,
  viewerId,
}: {
  botId: string;
  botAdmin: boolean;
  initiallyOpen: boolean;
  item: BotRoutineRecord;
  /** Who is looking, so whoever set it up reads "you" (viewer-words.ts). */
  viewerId: string | undefined;
}) {
  const control = useSwitch(botId, item);
  const [open, setOpen] = useState(initiallyOpen);
  const detailsId = useId();
  const line = statusLine(item, undefined, useReadOnly());
  const needsLook = lastRunNeedsLook(item);
  // A routine opens to its whole detail where Bot Admin can test and change it. The read waits for
  // the row to open, and a routine just drafted already has it.
  const isRoutine = botAdmin && item.kind === "routine";
  const detail = useQuery({
    ...botRoutineDetailQueryOptions(botId, item.id),
    enabled: isRoutine && open,
  });
  const [testId, setTestId] = useState<string | null>(null);
  const shownTestId = testId ?? detail.data?.lastTest?.id ?? null;
  // A draft until it is switched on, as the row says it, or its detail where the row doesn't.
  const isDraft =
    botAdmin && (item.draft ?? (isRoutine && detail.data?.draft === true));
  const posts =
    isRoutine && detail.data
      ? detail.data.destination.words
      : postsInWords(item, viewerId);
  // The app a routine listens to, where an app event starts it: its test uses your newest item there.
  const fromApp = isRoutine
    ? (detail.data?.startedBy?.appTitle ??
      (startsFromApp(item) ? item.source?.name : undefined))
    : undefined;
  return (
    <Item
      data-item-draft={isDraft ? "" : undefined}
      data-item-kind={item.kind}
      data-item-state={control.on ? "on" : item.state}
      size="sm"
    >
      <ItemMedia variant="icon">
        <KindIcon item={item} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="flex-wrap">
          <span className="min-w-0 break-words">{item.name}</span>
          <Badge variant="muted">{kindLabel(item)}</Badge>
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {summary(
            withEventWhen(item, isRoutine ? detail.data?.startedBy : null),
          )}
        </ItemDescription>
      </ItemContent>
      <ItemActions className="flex-wrap justify-end">
        {isRoutine ? (
          <TestRoutineButton
            botId={botId}
            fromApp={fromApp}
            name={item.name}
            onStarted={(test) => {
              setTestId(test.id);
              setOpen(true);
            }}
            routineId={item.id}
            tested={shownTestId !== null}
          />
        ) : null}
        {control.shown ? (
          <Switch
            aria-label={`${control.on ? "Pause" : "Turn on"} ${item.name}`}
            checked={control.on}
            disabled={control.pending}
            onCheckedChange={control.toggle}
          />
        ) : null}
        <Button
          aria-controls={detailsId}
          aria-expanded={open}
          aria-label={`${open ? "Hide" : "Show"} details for ${item.name}`}
          onClick={() => setOpen((was) => !was)}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <IconChevronDown
            className={cn(
              "transition-transform duration-150 motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </Button>
      </ItemActions>
      {isDraft ? (
        <ItemFooter className="pl-11">
          <DraftNote
            className="w-full"
            note={draftNoteOf(item, detail.data?.startedBy)}
          />
        </ItemFooter>
      ) : null}
      <ItemFooter className="flex-wrap justify-start gap-1.5 pl-11">
        <Chip>{posts}</Chip>
        <Chip>{`Set up by ${setUpByWords(item, viewerId)}`}</Chip>
        <span
          className={cn(
            "text-xs",
            needsLook ? "text-warning" : "text-muted-foreground",
          )}
          data-status-line=""
        >
          {line}
        </span>
      </ItemFooter>
      {control.failure ? (
        <ItemFooter className="pl-11">
          <p className="text-destructive text-xs" role="alert">
            {failureSaid(control.failure)}
          </p>
        </ItemFooter>
      ) : null}
      {isRoutine && shownTestId ? (
        <ItemFooter className="block pl-11">
          <TestResult botId={botId} routineId={item.id} testId={shownTestId} />
        </ItemFooter>
      ) : null}
      {open ? (
        <ItemFooter className="block pl-11" id={detailsId}>
          <Details
            botId={botId}
            detail={isRoutine ? (detail.data ?? null) : null}
            detailError={isRoutine ? detail.error : null}
            item={item}
            kind={control.kind}
            viewerId={viewerId}
          />
        </ItemFooter>
      ) : null}
    </Item>
  );
}

/** A test followed to its end: read again while it runs or waits on you. */
export function TestResult({
  botId,
  routineId,
  testId,
}: {
  botId: string;
  routineId: string;
  testId: string;
}) {
  const test = useQuery(botRoutineTestQueryOptions(botId, routineId, testId));
  if (test.data) return <RoutineTestResult test={test.data} />;
  if (test.error)
    return (
      <p className="text-destructive text-xs" role="alert">
        {failureSaid(test.error)}
      </p>
    );
  return null;
}

/** The prototype's detail rows, then the status line and the run history. */
export function Details({
  botId,
  detail,
  detailError,
  item,
  kind,
  viewerId,
}: {
  botId: string;
  /** A routine's whole detail, where Bot Admin opens one; null for any other item, or while it loads. */
  detail: BotRoutineDetailRecord | null;
  detailError: Error | null;
  item: BotRoutineRecord;
  kind: BotRoutineItemKind | null;
  viewerId: string | undefined;
}) {
  const does = detail?.instruction || item.does;
  // A routine an app event starts has no schedule to show or change: When says the app and its event.
  const startedBy = detail?.startedBy ?? null;
  const when = startedBy
    ? eventWhenWords(startedBy)
    : startsOnEvent(item)
      ? eventPhrase(item.when)
      : item.when;
  // Only if, for a routine an app event starts: the condition in words, how it's checked, and Change.
  const onlyIf: [string, ReactNode][] =
    detail && startedBy
      ? [
          [
            "Only if",
            <span
              className="flex flex-wrap items-start justify-between gap-2"
              key="only-if"
            >
              <span className="flex min-w-0 flex-col" data-only-if="">
                <span className="break-words">
                  {detail.onlyIf?.words ?? "Every event"}
                </span>
                {detail.onlyIf ? (
                  <span
                    className="text-muted-foreground text-xs"
                    data-checked-by={detail.onlyIf.checkedBy}
                  >
                    {detail.onlyIf.checkedByWords}
                  </span>
                ) : null}
                {detail.onlyIf ? <OnlyIfCode onlyIf={detail.onlyIf} /> : null}
              </span>
              <OnlyIfMenu botId={botId} routine={detail} />
            </span>,
          ],
        ]
      : item.onlyIf
        ? [["Only if", item.onlyIf]]
        : [];
  const rows: [string, ReactNode][] = [
    [startedBy || startsOnEvent(item) ? "When" : "Runs", when],
    ...onlyIf,
    ...(does ? [["Then", does] as [string, string]] : []),
    ...(item.partOf ? [["Part of", item.partOf.name] as [string, string]] : []),
    ...(detail ? [["Bot", RUNS_AS_BOT] as [string, string]] : []),
    ["Set up by", subjectWords(item.createdBy, viewerId)],
    [
      "Posts in",
      detail ? (
        <span
          className="flex flex-wrap items-center justify-between gap-2"
          key="posts-in"
        >
          <span className="min-w-0 break-words" data-posts-in="">
            {destinationWords(detail)}
          </span>
          <PostsInMenu botId={botId} routine={detail} />
        </span>
      ) : (
        postsInWords(item, viewerId).replace(/^Posts in /, "")
      ),
    ],
  ];
  return (
    <div className="flex flex-col gap-3 pt-1">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        {rows.map(([label, value], index) => (
          <div className="contents" key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd
              className="min-w-0 break-words"
              data-starts={
                index === 0 ? (startedBy ? "app-event" : "") : undefined
              }
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {detailError ? (
        <p className="text-destructive text-xs" role="alert">
          {failureSaid(detailError)}
        </p>
      ) : null}
      {kind ? (
        <section aria-label={`Run history of ${item.name}`}>
          <h4 className="mb-1.5 font-medium text-xs">Run history</h4>
          <RunHistory botId={botId} itemId={item.id} kind={kind} />
        </section>
      ) : null}
    </div>
  );
}

/** Every run, newest first: failed, skipped and waiting ones as well as the ones that finished. */
function RunHistory({
  botId,
  kind,
  itemId,
}: {
  botId: string;
  kind: BotRoutineItemKind;
  itemId: string;
}) {
  const runs = useInfiniteQuery(
    botRoutineRunsQueryOptions(botId, kind, itemId),
  );
  if (runs.isPending) return null;
  if (runs.error && !runs.data)
    return (
      <p className="text-destructive text-xs" role="alert">
        {failureSaid(runs.error)}
      </p>
    );
  if (!runs.data?.length)
    return <p className="text-muted-foreground text-xs">No runs yet.</p>;
  return (
    <>
      <ul className="flex w-full flex-col gap-1.5">
        {runs.data.map((run) => {
          const tone = runStatusOf(run.status);
          const said = runWords(run);
          return (
            <li
              className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs"
              data-run-status={run.status}
              key={run.id}
            >
              <span
                className={cn(
                  "inline-flex items-center gap-1.5",
                  tone?.className,
                )}
              >
                <span
                  className={cn(
                    "size-1.5 rounded-full",
                    tone?.dot ?? "bg-muted-foreground/40",
                  )}
                />
                {said.status}
              </span>
              <span className="text-muted-foreground">
                {said.started} · {relativeTime(run.startedAt)}
              </span>
              {run.why ? (
                <span className="basis-full text-muted-foreground">
                  {run.why}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
      <MoreRuns runs={runs} />
    </>
  );
}
