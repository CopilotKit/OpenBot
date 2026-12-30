import { Fragment } from "react";
import { IconRepeat } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useViewerId } from "@/lib/bot-admin/use-viewer-id";
import type {
  BotRoutineRecord,
  BotRoutineRunRecord,
} from "@/lib/bot-routines/queries";
import {
  kindLabel,
  lastRunNeedsLook,
  runWords,
  setUpByWords,
  statusLine,
  summary,
} from "@/lib/bot-routines/words";
import { useReadOnly } from "@/lib/licence/read-only";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { CardRows, ChangeRows } from "./admin-card-parts";
import { changeViewOf } from "./admin-tool-results";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import {
  SettingsChangeCard,
  type SettingsChangeState,
} from "./settings-change-card";
import { isObject, screenLinkOf, text } from "./skills-card-parts";

/**
 * `manage_bot_routines`, drawn: a Bot's routines and triggers as Bot Admin's Routines & triggers
 * lists them (the name, its kind, what it does in one sentence, where it stands, who set it up), one
 * of them paused or resumed, and one's run history.
 *
 * Read only from the tool's output and the call's arguments, so it is drawn the same live and from
 * history after a reload. The output has the API's shapes, and never a conversation's words.
 */

type Action = "list" | "pause" | "resume" | "runs";

const ACTIONS = new Set<string>(["list", "pause", "resume", "runs"]);

const actionOf = (value: unknown): Action | null =>
  typeof value === "string" && ACTIONS.has(value) ? (value as Action) : null;

const orNull = (value: unknown): string | null => text(value) || null;

/** An item as the API answers it, or null for one too broken to draw. */
export function botRoutineOf(value: unknown): BotRoutineRecord | null {
  if (!isObject(value) || !text(value.id) || !text(value.name)) return null;
  const by = isObject(value.createdBy) ? value.createdBy : {};
  const posts = isObject(value.postsIn) ? value.postsIn : {};
  const last = isObject(value.lastRun) ? value.lastRun : null;
  const source = isObject(value.source) ? value.source : null;
  const partOf = isObject(value.partOf) ? value.partOf : null;
  return {
    id: text(value.id),
    kind: text(value.kind) || "routine",
    name: text(value.name),
    state: text(value.state) || "on",
    source:
      source && text(source.name)
        ? { id: text(source.id), name: text(source.name) }
        : null,
    when: text(value.when),
    onlyIf: orNull(value.onlyIf),
    does: orNull(value.does),
    partOf:
      partOf && text(partOf.name)
        ? {
            kind: text(partOf.kind),
            id: text(partOf.id),
            name: text(partOf.name),
          }
        : null,
    createdBy: { id: text(by.id), name: text(by.name) || "Someone" },
    postsIn: {
      conversationId: orNull(posts.conversationId),
      title: orNull(posts.title),
      newEachRun: posts.newEachRun === true,
    },
    lastRun:
      last && text(last.at)
        ? {
            status: text(last.status),
            at: text(last.at),
            why: orNull(last.why),
          }
        : null,
    nextRunAt: orNull(value.nextRunAt),
    canResume: value.canResume !== false,
    ...(value.draft === true ? { draft: true } : {}),
  } as BotRoutineRecord;
}

const routinesOf = (value: unknown): BotRoutineRecord[] =>
  Array.isArray(value)
    ? value.flatMap((one) => {
        const item = botRoutineOf(one);
        return item ? [item] : [];
      })
    : [];

function runsOf(value: unknown): BotRoutineRunRecord[] {
  return Array.isArray(value)
    ? value.flatMap((one): BotRoutineRunRecord[] =>
        isObject(one) && text(one.id) && text(one.startedAt)
          ? [
              {
                id: text(one.id),
                status: text(one.status),
                startedAt: text(one.startedAt),
                finishedAt: orNull(one.finishedAt),
                why: orNull(one.why),
                source: text(one.source) || "schedule",
              } as BotRoutineRunRecord,
            ]
          : [],
      )
    : [];
}

/** One item, as its row on Routines & triggers says it. */
export function BotRoutineRow({ item }: { item: BotRoutineRecord }) {
  const viewerId = useViewerId();
  const readOnly = useReadOnly();
  return (
    <Item
      data-item-kind={item.kind}
      data-item-state={item.state}
      data-row="bot-routine"
      size="sm"
    >
      <ItemContent className="min-w-0">
        <ItemTitle className="w-auto flex-wrap">
          <span className="min-w-0 break-words">{item.name}</span>
          <Badge variant="muted">{kindLabel(item)}</Badge>
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {summary(item)}
        </ItemDescription>
        <p
          className={cn(
            "text-xs",
            lastRunNeedsLook(item) ? "text-warning" : "text-muted-foreground",
          )}
        >
          {`${statusLine(item, undefined, readOnly)} · Set up by ${setUpByWords(item, viewerId)}`}
        </p>
      </ItemContent>
    </Item>
  );
}

function RoutineList({ items }: { items: readonly BotRoutineRecord[] }) {
  if (items.length === 0)
    return (
      <CardRows>
        <Item data-row="bot-routines-none" size="sm">
          <ItemContent>
            <ItemTitle>Routines & triggers</ItemTitle>
            <ItemDescription className="line-clamp-none">
              This Bot has no routines or triggers yet.
            </ItemDescription>
          </ItemContent>
        </Item>
      </CardRows>
    );
  return (
    <CardRows>
      {items.map((item, index) => (
        <Fragment key={`${item.kind}:${item.id}`}>
          {index > 0 ? <Separator /> : null}
          <BotRoutineRow item={item} />
        </Fragment>
      ))}
    </CardRows>
  );
}

function RunList({
  item,
  runs,
}: {
  item: BotRoutineRecord | null;
  runs: readonly BotRoutineRunRecord[];
}) {
  return (
    <div className="flex flex-col gap-2">
      {item ? (
        <CardRows>
          <BotRoutineRow item={item} />
        </CardRows>
      ) : null}
      {runs.length === 0 ? (
        <p className="text-muted-foreground text-sm">No runs yet.</p>
      ) : (
        <ul aria-label="Run history" className="flex flex-col gap-1.5">
          {runs.map((run) => {
            const said = runWords(run);
            return (
              <li
                className="flex flex-wrap gap-x-2 text-xs"
                data-run-status={run.status}
                key={run.id}
              >
                <span
                  className={cn(
                    run.status === "failed" && "text-destructive",
                    (run.status === "skipped" || run.status === "stopped") &&
                      "text-warning",
                  )}
                >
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
      )}
    </div>
  );
}

function titleOf(action: Action | null, done: boolean): string {
  switch (action) {
    case "list":
      return "Routines & triggers";
    case "pause":
      return done ? "Paused" : "Pause a routine or trigger";
    case "resume":
      return done ? "Turned on" : "Turn on a routine or trigger";
    case "runs":
      return "Run history";
    default:
      return "Routines & triggers";
  }
}

const READING = { running: "Reading…", done: "Read", refused: "Not read" };

const LABELS: Record<Action, Partial<Record<SettingsChangeState, string>>> = {
  list: READING,
  runs: READING,
  pause: { running: "Pausing", done: "Paused", refused: "Not paused" },
  resume: {
    running: "Turning on",
    done: "Turned on",
    refused: "Not turned on",
  },
};

export function ManageBotRoutinesCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const action = actionOf(args.action);
  const done = state === "done";
  const link = done ? screenLinkOf(output?.screens) : undefined;
  const item = botRoutineOf(output?.item);
  const lead = !done ? undefined : action === "list" ? (
    <RoutineList items={routinesOf(output?.items)} />
  ) : action === "runs" ? (
    <RunList item={item} runs={runsOf(output?.runs)} />
  ) : item ? (
    <CardRows>
      <BotRoutineRow item={item} />
    </CardRows>
  ) : undefined;
  return (
    <SettingsChangeCard
      change={null}
      icon={IconRepeat}
      lead={lead}
      state={state}
      title={titleOf(action, done)}
      {...(action ? { stateLabels: LABELS[action] } : {})}
      {...(reason ? { reason } : {})}
      {...(link ? { link } : {})}
    />
  );
}

/**
 * What the approval card shows while it waits: the change in a sentence, then its state before and
 * after ("On" to "Paused").
 */
export const ManageBotRoutinesApproval: SettingsApprovalBody = ({
  args,
  change,
}) => {
  const view = changeViewOf(change);
  return (
    <div
      className="flex flex-col gap-3"
      data-bot-routines-approval={actionOf(args.action) ?? undefined}
    >
      {change.summary ? <p className="text-sm">{change.summary}</p> : null}
      {view && view.changes.length > 0 ? (
        <ChangeRows changes={view.changes} icon={IconRepeat} />
      ) : null}
    </div>
  );
};
