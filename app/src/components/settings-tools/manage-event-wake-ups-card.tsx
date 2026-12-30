import { Fragment } from "react";
import { wakeUpLine } from "@/components/bot-proactivity/wake-up-line";
import { IconBolt } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useReadOnly } from "@/lib/licence/read-only";
import { OFF_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { relativeTime } from "@/lib/relative-time";
import { CardRows, ChangeRows } from "./admin-card-parts";
import { changeViewOf } from "./admin-tool-results";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import {
  SettingsChangeCard,
  type SettingsChangeState,
} from "./settings-change-card";
import { isObject, screenLinkOf, text } from "./skills-card-parts";

/**
 * `manage_event_wake_ups`, drawn: the events that wake a check-in between its scheduled looks, as the
 * Bot's Proactivity tab lists them under Wakes when ("A new email arrives in Gmail · only if it's
 * from my boss", and "Off" when switched off), the events the person can pick from, a test against recent
 * events as Add event's Test results draws it, and an event added, changed (its condition, or
 * switched off or on) or removed.
 *
 * Read only from the tool's output and the call's arguments, so it is drawn the same live and from
 * history after a reload. A signing secret is never in either.
 */

type Action = "list" | "sources" | "test" | "add" | "change" | "remove";

const ACTIONS = new Set<string>([
  "list",
  "sources",
  "test",
  "add",
  "change",
  "remove",
]);

const actionOf = (value: unknown): Action | null =>
  typeof value === "string" && ACTIONS.has(value) ? (value as Action) : null;

type WakeUp = {
  id: string;
  eventName: string;
  condition: string | null;
  enabled: boolean;
  address: string | null;
  waitingForSecret: boolean;
  lastWokeAt: string | null;
};

export function wakeUpOf(value: unknown): WakeUp | null {
  if (!isObject(value) || !text(value.eventName)) return null;
  return {
    id: text(value.id) || text(value.eventName),
    eventName: text(value.eventName),
    condition: text(value.condition) || null,
    enabled: value.enabled !== false,
    address: text(value.address) || null,
    waitingForSecret: value.waitingForSecret === true,
    lastWokeAt: text(value.lastWokeAt) || null,
  };
}

const wakeUpsOf = (value: unknown): WakeUp[] =>
  Array.isArray(value)
    ? value.flatMap((one) => {
        const wakeUp = wakeUpOf(one);
        return wakeUp ? [wakeUp] : [];
      })
    : [];

/** Where a wake-up stands, in the words its row on Proactivity uses. */
function statusOf(wakeUp: WakeUp, removed: boolean, readOnly: boolean): string {
  if (removed) return "Removed. It no longer wakes the Bot.";
  const status = [
    wakeUp.enabled ? (readOnly ? OFF_WHILE_READ_ONLY : null) : "Off",
    wakeUp.waitingForSecret ? "Waiting for its signing secret" : null,
    wakeUp.lastWokeAt
      ? `Last woke it ${relativeTime(wakeUp.lastWokeAt)}`
      : null,
  ].filter(Boolean);
  return status.length > 0 ? status.join(" · ") : "Wakes it when this happens";
}

/**
 * One event that wakes the check-in, as Wakes when draws its row: the event and its condition on one
 * line, and where it stands ("Off" when switched off). A condition just replaced is struck through
 * under it.
 */
export function WakeUpRow({
  wakeUp,
  was,
  removed = false,
}: {
  wakeUp: WakeUp;
  /** The line before a change, struck through under the new one. */
  was?: string | null;
  removed?: boolean;
}) {
  const readOnly = useReadOnly();
  return (
    <Item
      data-enabled={removed ? undefined : wakeUp.enabled}
      data-row="wake-up"
      data-wake-up={wakeUp.id}
      size="sm"
    >
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none w-auto break-words">
          {wakeUpLine(wakeUp)}
        </ItemTitle>
        {was ? (
          <p
            className="break-words text-muted-foreground text-sm line-through decoration-foreground/30"
            data-was
          >
            {was}
          </p>
        ) : null}
        <ItemDescription className="line-clamp-none">
          {statusOf(wakeUp, removed, readOnly)}
        </ItemDescription>
        {wakeUp.address && !removed ? (
          <p className="break-all text-muted-foreground text-xs">
            Send events to {wakeUp.address}
          </p>
        ) : null}
      </ItemContent>
    </Item>
  );
}

function WakeUpList({ wakeUps }: { wakeUps: readonly WakeUp[] }) {
  if (wakeUps.length === 0)
    return (
      <CardRows>
        <Item data-row="wakes-when-none" size="sm">
          <ItemContent>
            <ItemTitle>Wakes when</ItemTitle>
            <ItemDescription className="line-clamp-none">
              Nothing wakes it between looks yet.
            </ItemDescription>
          </ItemContent>
        </Item>
      </CardRows>
    );
  return (
    <CardRows>
      {wakeUps.map((wakeUp, index) => (
        <Fragment key={wakeUp.id}>
          {index > 0 ? <Separator /> : null}
          <WakeUpRow wakeUp={wakeUp} />
        </Fragment>
      ))}
    </CardRows>
  );
}

type Source = {
  name: string;
  available: boolean;
  unavailableReason: string | null;
  events: string[];
};

function sourcesOf(value: unknown): Source[] {
  return Array.isArray(value)
    ? value.flatMap((one): Source[] =>
        isObject(one) && text(one.name)
          ? [
              {
                name: text(one.name),
                available: one.available !== false,
                unavailableReason: text(one.unavailableReason) || null,
                events: Array.isArray(one.events)
                  ? one.events.flatMap((event) =>
                      isObject(event) && text(event.eventName)
                        ? [text(event.eventName)]
                        : [],
                    )
                  : [],
              },
            ]
          : [],
      )
    : [];
}

function SourceList({
  sources,
  limits,
}: {
  sources: readonly Source[];
  limits: unknown;
}) {
  const perHour =
    isObject(limits) && typeof limits.eventsPerHour === "number"
      ? limits.eventsPerHour
      : null;
  const perDay =
    isObject(limits) && typeof limits.eventsPerDay === "number"
      ? limits.eventsPerDay
      : null;
  return (
    <div className="flex flex-col gap-2">
      <CardRows>
        {sources.map((source, index) => (
          <Fragment key={source.name}>
            {index > 0 ? <Separator /> : null}
            <Item data-row="wake-source" size="sm">
              <ItemContent className="min-w-0">
                <ItemTitle>{source.name}</ItemTitle>
                <ItemDescription className="line-clamp-2">
                  {source.available
                    ? source.events.join(" · ") || "Any event it sends"
                    : (source.unavailableReason ?? "Not available")}
                </ItemDescription>
              </ItemContent>
              {source.available ? null : (
                <ItemActions>
                  <Badge variant="muted">Not connected</Badge>
                </ItemActions>
              )}
            </Item>
          </Fragment>
        ))}
      </CardRows>
      {perHour !== null && perDay !== null ? (
        <p className="text-muted-foreground text-xs">
          Up to {perHour} events an hour and {perDay} a day wake it.
        </p>
      ) : null}
    </div>
  );
}

type Tested = {
  events: {
    summary: string;
    receivedAt: string;
    wouldWake: boolean;
    reason: string | null;
  }[];
  readFrom: string | null;
  note: string | null;
};

function testedOf(value: unknown): Tested | null {
  if (!isObject(value)) return null;
  return {
    events: Array.isArray(value.events)
      ? value.events.flatMap((event) =>
          isObject(event) && text(event.summary)
            ? [
                {
                  summary: text(event.summary),
                  receivedAt: text(event.receivedAt),
                  wouldWake: event.wouldWake === true,
                  reason: text(event.reason) || null,
                },
              ]
            : [],
        )
      : [],
    readFrom: text(value.readFrom) || null,
    note: text(value.note) || null,
  };
}

/** A test against recent events, as Add event's Test results draws it. */
function TestResults({ tested }: { tested: Tested }) {
  if (tested.events.length === 0)
    return (
      <p className="text-muted-foreground text-sm">
        {tested.note ?? "No events of this kind have arrived yet."}
      </p>
    );
  const woke = tested.events.filter((event) => event.wouldWake).length;
  const count = tested.events.length;
  const last = tested.readFrom
    ? `your last ${count} in ${tested.readFrom}`
    : `the last ${count}`;
  return (
    <section aria-label="Test results" className="flex flex-col gap-2">
      <p className="text-sm">
        {woke === 0
          ? `None of ${last} would wake it.`
          : `${woke} of ${last} would wake it.`}
      </p>
      <CardRows>
        {tested.events.map((event, index) => (
          <Fragment key={`${event.receivedAt}-${event.summary}`}>
            {index > 0 ? <Separator /> : null}
            <Item
              data-row="test-event"
              data-would-wake={event.wouldWake}
              size="sm"
            >
              <ItemContent className="min-w-0">
                <ItemTitle className="line-clamp-2">{event.summary}</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {[
                    event.receivedAt ? relativeTime(event.receivedAt) : null,
                    event.reason,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Badge variant={event.wouldWake ? "secondary" : "muted"}>
                  {event.wouldWake ? "Would wake it" : "Wouldn't wake it"}
                </Badge>
              </ItemActions>
            </Item>
          </Fragment>
        ))}
      </CardRows>
      {tested.readFrom ? (
        <p className="text-muted-foreground text-xs">
          Read just now from your {tested.readFrom}. Nothing there was changed.
        </p>
      ) : null}
    </section>
  );
}

function titleOf(action: Action | null, done: boolean): string {
  switch (action) {
    case "list":
      return "Wakes when";
    case "sources":
      return "Events you can pick from";
    case "test":
      return "Test an event";
    case "add":
      return done ? "Event added" : "Add an event that wakes it";
    case "change":
      return done ? "Event changed" : "Change an event that wakes it";
    case "remove":
      return done ? "Event removed" : "Stop an event waking it";
    default:
      return "Events that wake it";
  }
}

const READING = { running: "Reading…", done: "Read", refused: "Not read" };

const LABELS: Record<Action, Partial<Record<SettingsChangeState, string>>> = {
  list: READING,
  sources: READING,
  test: { running: "Testing…", done: "Tested", refused: "Not tested" },
  add: { running: "Adding", done: "Added", refused: "Not added" },
  change: {},
  remove: { running: "Removing", done: "Removed", refused: "Not removed" },
};

/** The line a changed wake-up read before, when its condition is what changed. */
function wasLine(before: WakeUp | null, after: WakeUp): string | null {
  return before && before.condition !== after.condition
    ? wakeUpLine(before)
    : null;
}

function beforeAndAfter(change: unknown): {
  before: WakeUp | null;
  after: WakeUp | null;
} {
  const record = isObject(change) ? change : {};
  return {
    before: isObject(record.before)
      ? wakeUpOf(record.before.eventWakeUp)
      : null,
    after: isObject(record.after) ? wakeUpOf(record.after.eventWakeUp) : null,
  };
}

export function ManageEventWakeUpsCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const action = actionOf(args.action);
  const done = state === "done";
  const link = done ? screenLinkOf(output?.screens) : undefined;
  const wakeUp = wakeUpOf(output?.eventWakeUp);
  const sources = sourcesOf(output?.sources);
  const tested = testedOf(output?.tested);
  const lead = !done ? undefined : action === "list" ? (
    <WakeUpList wakeUps={wakeUpsOf(output?.eventWakeUps)} />
  ) : action === "sources" && sources.length > 0 ? (
    <SourceList limits={output?.limits} sources={sources} />
  ) : action === "test" && tested ? (
    <TestResults tested={tested} />
  ) : wakeUp ? (
    <CardRows>
      <WakeUpRow
        removed={action === "remove"}
        wakeUp={wakeUp}
        was={
          action === "change"
            ? wasLine(beforeAndAfter(output).before, wakeUp)
            : null
        }
      />
    </CardRows>
  ) : undefined;
  return (
    <SettingsChangeCard
      change={null}
      icon={IconBolt}
      lead={lead}
      state={state}
      title={titleOf(action, done)}
      {...(action && Object.keys(LABELS[action]).length > 0
        ? { stateLabels: LABELS[action] }
        : {})}
      {...(reason ? { reason } : {})}
      {...(link ? { link } : {})}
    />
  );
}

/**
 * What the approval card shows while it waits: the change in a sentence, then the wake-up as it will
 * read on Proactivity (a change), or the event added or stopped.
 */
export const ManageEventWakeUpsApproval: SettingsApprovalBody = ({
  args,
  change,
}) => {
  const action = actionOf(args.action);
  const { before, after } = beforeAndAfter(change);
  const view = changeViewOf(change);
  return (
    <div className="flex flex-col gap-3" data-event-wake-ups-approval={action}>
      {change.summary ? <p className="text-sm">{change.summary}</p> : null}
      {action === "change" && after ? (
        <CardRows>
          <WakeUpRow wakeUp={after} was={wasLine(before, after)} />
        </CardRows>
      ) : view && view.changes.length > 0 ? (
        <ChangeRows changes={view.changes} icon={IconBolt} />
      ) : null}
    </div>
  );
};
