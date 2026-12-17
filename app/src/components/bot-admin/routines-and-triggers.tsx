import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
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
import { setBotRoutineOnMutationOptions } from "@/lib/bot-routines/mutations";
import {
  type BotRoutineRecord,
  botRoutineRunsQueryOptions,
  botRoutinesQueryOptions,
  requestKind,
} from "@/lib/bot-routines/queries";
import {
  kindLabel,
  lastRunNeedsLook,
  postsInWords,
  runWords,
  startsOnEvent,
  statusLine,
  summary,
} from "@/lib/bot-routines/words";
import { failureSaid } from "@/lib/load-failure";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * Bot Admin's list of everything that starts one Bot on its own: its routines, goals, proactive
 * checks, goal triggers and event wake-ups, whoever set each up, with the author named. Each row
 * says what it does in one sentence and where it stands in one line, switches on and off at once,
 * and opens to its details and its run history. Creating one, and Test, are not here.
 *
 * Drawn inside the Bot page's Routines & triggers tab, which only shows where Bot Admin is on.
 */
export function BotRoutinesAndTriggers({ botId }: { botId: string }) {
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
      // The prototype's line points at the box above that describes a new one, which comes with
      // creating routines here; until then it says where they show.
      <PageEmpty icon={IconRepeat} title="Nothing yet">
        Routines and triggers anyone sets up for this Bot show here.
      </PageEmpty>
    );
  return (
    <PageRows>
      {items.data.map((item, index) => (
        <div key={`${item.kind}:${item.id}`}>
          {index > 0 ? <Separator /> : null}
          <RoutineOrTriggerRow
            botId={botId}
            item={item}
            mine={item.createdBy.id === me.data?.id}
          />
        </div>
      ))}
    </PageRows>
  );
}

function KindIcon({ item }: { item: BotRoutineRecord }) {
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
      return <IconClock />;
  }
}

/**
 * The switch: on is running, off is paused. The words say what a press does ("Pause Weekly
 * digest", "Turn on Weekly digest"), as the prototype's do. A completed goal has none, since nothing
 * turns it back on, and neither has an item of a kind this app can't ask about.
 */
function useSwitch(botId: string, item: BotRoutineRecord) {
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
  item,
  mine,
}: {
  botId: string;
  item: BotRoutineRecord;
  mine: boolean;
}) {
  const control = useSwitch(botId, item);
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const line = statusLine(item);
  const needsLook = lastRunNeedsLook(item);
  return (
    <Item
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
          {summary(item)}
        </ItemDescription>
      </ItemContent>
      <ItemActions className="flex-wrap justify-end">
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
      <ItemFooter className="flex-wrap justify-start gap-1.5 pl-11">
        <Chip>{postsInWords(item, mine)}</Chip>
        <Chip>
          {mine ? "Set up by you" : `Set up by ${item.createdBy.name}`}
        </Chip>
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
      {open ? (
        <ItemFooter className="block pl-11" id={detailsId}>
          <Details botId={botId} item={item} kind={control.kind} mine={mine} />
        </ItemFooter>
      ) : null}
    </Item>
  );
}

/** The prototype's detail rows, then the status line and the run history. */
function Details({
  botId,
  item,
  kind,
  mine,
}: {
  botId: string;
  item: BotRoutineRecord;
  kind: BotRoutineItemKind | null;
  mine: boolean;
}) {
  const rows: [string, string][] = [
    [startsOnEvent(item) ? "When" : "Runs", item.when],
    ...(item.onlyIf ? [["Only if", item.onlyIf] as [string, string]] : []),
    ...(item.does ? [["Then", item.does] as [string, string]] : []),
    ...(item.partOf ? [["Part of", item.partOf.name] as [string, string]] : []),
    ["Set up by", mine ? "You" : item.createdBy.name],
    ["Posts in", postsInWords(item, mine).replace(/^Posts in /, "")],
  ];
  return (
    <div className="flex flex-col gap-3 pt-1">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        {rows.map(([label, value]) => (
          <div className="contents" key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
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
