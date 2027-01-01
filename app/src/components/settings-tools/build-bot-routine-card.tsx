import { Fragment } from "react";
import {
  DraftNote,
  RoutineTestResult,
} from "@/components/bot-admin/routine-test-result";
import { IconRepeat } from "@/components/icons";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import type {
  BotRoutineDetailRecord,
  BotRoutineTestRecord,
} from "@/lib/bot-routines/queries";
import {
  draftNoteOf,
  NOT_ROUTINE,
  withEventWhen,
} from "@/lib/bot-routines/test-words";
import { kindLabel, statusLine, summary } from "@/lib/bot-routines/words";
import { useReadOnly } from "@/lib/licence/read-only";
import { CardRows, ChangeRows } from "./admin-card-parts";
import { changeViewOf } from "./admin-tool-results";
import { botRoutineOf } from "./manage-bot-routines-card";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import {
  SettingsChangeCard,
  type SettingsChangeState,
} from "./settings-change-card";
import { isObject, screenLinkOf, text } from "./skills-card-parts";

/**
 * `build_bot_routine`, drawn: a routine drafted for a Bot from a description, paused, with the note
 * that says to test it and then turn it on; where its runs post, changed; and a test of it, with the
 * same result panel Routines & triggers shows (what it started with, the condition's answer, the
 * preview that went only to you, the writes simulated).
 *
 * It also draws the apps whose events can start a routine (`events`, as More triggers lists them),
 * and a trigger drafted from one of those events (`from_event`): the routine with "New trigger from
 * Gmail" on its note, and what changed (a routine, paused, that starts when Gmail sends a new email).
 *
 * Read only from the tool's output and the call's arguments, so it is drawn the same live and from
 * history after a reload. The output has the API's shapes: `routine` a BotRoutineDetail, `reading`
 * a BotRoutineDraftReading, `test` a BotRoutineTest, `catalogue` a BotRoutineEventCatalogue.
 */

type Action =
  | "draft"
  | "get"
  | "change"
  | "test"
  | "test_result"
  | "events"
  | "from_event";

const ACTIONS = new Set<string>([
  "draft",
  "get",
  "change",
  "test",
  "test_result",
  "events",
  "from_event",
]);

const actionOf = (value: unknown): Action | null =>
  typeof value === "string" && ACTIONS.has(value) ? (value as Action) : null;

const orNull = (value: unknown): string | null => text(value) || null;

/** A routine in full as the API answers it, or null for one too broken to draw. */
export function routineDetailOf(value: unknown): BotRoutineDetailRecord | null {
  if (!isObject(value)) return null;
  const item = botRoutineOf(value.item);
  if (!item) return null;
  const where = isObject(value.destination) ? value.destination : {};
  return {
    item: { ...item, draft: value.draft === true || item.draft === true },
    draft: value.draft === true,
    instruction: text(value.instruction),
    cron: text(value.cron),
    timezone: text(value.timezone),
    destination: {
      mode: text(where.mode) || "conversation",
      conversationTitle: orNull(where.conversationTitle),
      titleTemplate: orNull(where.titleTemplate),
      eventKey: orNull(where.eventKey),
      words: text(where.words),
    },
    lastTest: testOf(value.lastTest),
    startedBy: startedByOf(value.startedBy),
    onlyIf: onlyIfOf(value.onlyIf),
  } as BotRoutineDetailRecord;
}

/** The condition an event must meet before the routine runs, or null for none. */
function onlyIfOf(value: unknown): BotRoutineDetailRecord["onlyIf"] {
  if (!isObject(value) || !text(value.words)) return null;
  return {
    words: text(value.words),
    checkedBy: text(value.checkedBy) === "bot" ? "bot" : "rule",
    checkedByWords: text(value.checkedByWords),
    rules: Array.isArray(value.rules)
      ? value.rules.flatMap((rule) =>
          isObject(rule) && text(rule.field) && text(rule.operator)
            ? [
                {
                  field: text(rule.field),
                  operator: text(rule.operator),
                  value: text(rule.value),
                },
              ]
            : [],
        )
      : [],
  };
}

/** The app event that starts a routine, or null for one on a schedule. */
function startedByOf(value: unknown): BotRoutineDetailRecord["startedBy"] {
  if (!isObject(value) || !text(value.appTitle) || !text(value.eventName))
    return null;
  return {
    appId: text(value.appId),
    appTitle: text(value.appTitle),
    logo: orNull(value.logo),
    eventType: text(value.eventType),
    eventName: text(value.eventName),
  };
}

/** One app of the Bot's, and the events it can send, as `listBotRoutineEvents` answers it. */
type CatalogueApp = {
  appId: string;
  title: string;
  logo: string | null;
  events: { type: string; name: string }[];
  note: string | null;
};

/** The catalogue `events` read, or null for an answer too broken to draw. */
export function catalogueOf(
  value: unknown,
): { apps: CatalogueApp[]; note: string | null } | null {
  if (!isObject(value) || !Array.isArray(value.apps)) return null;
  const apps = value.apps.flatMap((app): CatalogueApp[] => {
    if (!isObject(app) || !text(app.appId) || !text(app.title)) return [];
    const events = Array.isArray(app.events) ? app.events : [];
    return [
      {
        appId: text(app.appId),
        title: text(app.title),
        logo: orNull(app.logo),
        events: events.flatMap((event) =>
          isObject(event) && text(event.type) && text(event.name)
            ? [{ type: text(event.type), name: text(event.name) }]
            : [],
        ),
        note: orNull(app.note),
      },
    ];
  });
  return { apps, note: orNull(value.note) };
}

/**
 * The apps whose events can start one of the Bot's routines, as More triggers lists them: each app
 * by its logo and name, its events, and the server's note where the person can't use them yet.
 */
function EventCatalogue({
  catalogue,
}: {
  catalogue: NonNullable<ReturnType<typeof catalogueOf>>;
}) {
  if (catalogue.apps.length === 0)
    return (
      <p className="text-sm" data-events-note="" role="status">
        {catalogue.note ??
          "None of this Bot's connectors can start a routine yet."}
      </p>
    );
  return (
    <CardRows>
      {catalogue.apps.map((app, index) => (
        <Fragment key={app.appId}>
          {index > 0 ? <Separator /> : null}
          <Item data-app-id={app.appId} data-row="routine-event-app" size="sm">
            <ItemMedia className="size-8 rounded-md border border-border bg-background">
              <PluginLogo appId={app.appId} logo={app.logo} name={app.title} />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="w-auto">{app.title}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {app.events.map((event) => event.name).join(" · ") ||
                  "No events that can start a routine."}
              </ItemDescription>
              {app.note ? (
                <ItemDescription
                  className="line-clamp-none text-xs"
                  data-events-note=""
                >
                  {app.note}
                </ItemDescription>
              ) : null}
            </ItemContent>
          </Item>
        </Fragment>
      ))}
    </CardRows>
  );
}

/** A test as the API answers it, or null for none. */
export function testOf(value: unknown): BotRoutineTestRecord | null {
  if (!isObject(value) || !text(value.id) || !text(value.status)) return null;
  const gate = isObject(value.gate) ? value.gate : {};
  const ranAs = isObject(value.ranAs) ? value.ranAs : {};
  return {
    id: text(value.id),
    status: text(value.status),
    startedAt: text(value.startedAt),
    finishedAt: orNull(value.finishedAt),
    why: orNull(value.why),
    ranAs: { id: text(ranAs.id), name: text(ranAs.name) },
    writes: text(value.writes) || "real",
    simulatedWrites:
      typeof value.simulatedWrites === "number" ? value.simulatedWrites : 0,
    input: text(value.input),
    gate: {
      condition: orNull(gate.condition),
      answer: text(gate.answer) || "none",
      words: text(gate.words),
    },
    conversationId: orNull(value.conversationId),
    wouldHavePostedIn: text(value.wouldHavePostedIn),
  } as BotRoutineTestRecord;
}

/** One routine as its open card on Routines & triggers says it: name, when and what, where it posts. */
export function BuiltRoutine({ routine }: { routine: BotRoutineDetailRecord }) {
  const readOnly = useReadOnly();
  const { item } = routine;
  return (
    <Item
      data-item-draft={routine.draft ? "" : undefined}
      data-item-kind={item.kind}
      data-item-state={item.state}
      data-row="built-bot-routine"
      size="sm"
    >
      <ItemContent className="min-w-0">
        <ItemTitle className="w-auto flex-wrap">
          <span className="min-w-0 break-words">{item.name}</span>
          <Badge variant="muted">{kindLabel(item)}</Badge>
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {summary(
            withEventWhen(
              { ...item, does: routine.instruction || item.does },
              routine.startedBy,
            ),
          )}
        </ItemDescription>
      </ItemContent>
      <ItemFooter className="flex-wrap justify-start gap-1.5">
        {routine.destination.words ? (
          // The server's words, of any length: they wrap in the narrow chat column, never clip.
          <Badge
            className="h-auto max-w-full whitespace-normal text-left"
            data-posts-in=""
            variant="outline"
          >
            {routine.destination.words}
          </Badge>
        ) : null}
        {routine.onlyIf ? (
          <Badge
            className="h-auto max-w-full whitespace-normal text-left"
            data-only-if=""
            variant="outline"
          >
            Only if {routine.onlyIf.words}
          </Badge>
        ) : null}
        <span className="text-muted-foreground text-xs">
          {statusLine(item, undefined, readOnly)}
        </span>
      </ItemFooter>
      {routine.draft ? (
        <ItemFooter>
          <DraftNote
            className="w-full"
            note={draftNoteOf(item, routine.startedBy)}
          />
        </ItemFooter>
      ) : null}
    </Item>
  );
}

/** The sentence a description that made nothing gets back. */
function readingWords(reading: Record<string, unknown>): string {
  if (reading.outcome === "notRoutine") return NOT_ROUTINE;
  return text(reading.detail) || NOT_ROUTINE;
}

function titleOf(
  action: Action | null,
  done: boolean,
  drafted: boolean,
): string {
  switch (action) {
    case "draft":
      if (!done) return "Draft a routine";
      return drafted ? "Drafted a routine" : "Nothing drafted";
    case "change":
      return done ? "Routine changed" : "Change a routine";
    case "test":
      return done ? "Testing a routine" : "Test a routine";
    case "test_result":
      return "Test result";
    case "events":
      return "Connectors that can start a routine";
    case "from_event":
      if (!done) return "Draft a trigger from a connector event";
      return drafted ? "Drafted a trigger" : "Nothing drafted";
    default:
      return "Routine";
  }
}

const READING = { running: "Reading…", done: "Read", refused: "Not read" };

const DRAFTING = {
  running: "Drafting",
  done: "Drafted",
  refused: "Not drafted",
};

const LABELS: Record<Action, Partial<Record<SettingsChangeState, string>>> = {
  get: READING,
  test_result: READING,
  events: READING,
  draft: DRAFTING,
  from_event: DRAFTING,
  change: { running: "Saving", done: "Saved", refused: "Not saved" },
  test: { running: "Starting", done: "Started", refused: "Not tested" },
};

export function BuildBotRoutineCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const action = actionOf(args.action);
  const done = state === "done";
  const link = done ? screenLinkOf(output?.screens) : undefined;
  const reading = isObject(output?.reading) ? output.reading : null;
  const routine =
    routineDetailOf(output?.routine) ?? routineDetailOf(reading?.routine);
  const test = testOf(output?.test);
  const catalogue = action === "events" ? catalogueOf(output?.catalogue) : null;
  const view =
    action === "change" || action === "from_event"
      ? changeViewOf(output)
      : undefined;
  const drafted = Boolean(routine) && reading?.outcome !== "notRoutine";
  // A description that made nothing reads "Not drafted", never a green "Drafted" over "Nothing drafted".
  const shownState: SettingsChangeState =
    (action === "draft" || action === "from_event") && done && !drafted
      ? "refused"
      : state;
  const lead = !done ? undefined : (
    <div className="flex flex-col gap-2">
      {catalogue ? <EventCatalogue catalogue={catalogue} /> : null}
      {reading && !routine ? (
        <p
          className="text-sm"
          data-draft-outcome={text(reading.outcome)}
          role="status"
        >
          {readingWords(reading)}
        </p>
      ) : null}
      {routine ? (
        <CardRows>
          <BuiltRoutine routine={routine} />
        </CardRows>
      ) : null}
      {view && view.changes.length > 0 ? (
        <ChangeRows changes={view.changes} icon={IconRepeat} />
      ) : null}
      {test ? <RoutineTestResult test={test} /> : null}
    </div>
  );
  return (
    <SettingsChangeCard
      change={null}
      icon={IconRepeat}
      lead={lead}
      state={shownState}
      title={titleOf(action, done, drafted)}
      {...(action ? { stateLabels: LABELS[action] } : {})}
      {...(reason ? { reason } : {})}
      {...(link ? { link } : {})}
    />
  );
}

/**
 * What the approval card shows while a draft, a change or a test waits: the ask in a sentence, then
 * the routine before and after (paused, where it posts), as the server words it.
 */
export const BuildBotRoutineApproval: SettingsApprovalBody = ({
  args,
  change,
}) => {
  const view = changeViewOf(change);
  return (
    <div
      className="flex flex-col gap-3"
      data-build-bot-routine-approval={actionOf(args.action) ?? undefined}
    >
      {change.summary ? <p className="text-sm">{change.summary}</p> : null}
      {view && view.changes.length > 0 ? (
        <ChangeRows changes={view.changes} icon={IconRepeat} />
      ) : null}
    </div>
  );
};
