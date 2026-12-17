import { IconRepeat } from "@/components/icons";
import {
  DraftNote,
  RoutineTestResult,
} from "@/components/bot-admin/routine-test-result";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from "@/components/ui/item";
import type {
  BotRoutineDetailRecord,
  BotRoutineTestRecord,
} from "@/lib/bot-routines/queries";
import { NOT_ROUTINE } from "@/lib/bot-routines/test-words";
import { kindLabel, statusLine, summary } from "@/lib/bot-routines/words";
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
 * Read only from the tool's output and the call's arguments, so it is drawn the same live and from
 * history after a reload. The output has the API's shapes: `routine` a BotRoutineDetail, `reading`
 * a BotRoutineDraftReading, `test` a BotRoutineTest.
 */

type Action = "draft" | "get" | "change" | "test" | "test_result";

const ACTIONS = new Set<string>([
  "draft",
  "get",
  "change",
  "test",
  "test_result",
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
  } as BotRoutineDetailRecord;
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
          {summary({ ...item, does: routine.instruction || item.does })}
        </ItemDescription>
      </ItemContent>
      <ItemFooter className="flex-wrap justify-start gap-1.5">
        {routine.destination.words ? (
          <Badge data-posts-in="" variant="outline">
            {routine.destination.words}
          </Badge>
        ) : null}
        <span className="text-muted-foreground text-xs">
          {statusLine(item)}
        </span>
      </ItemFooter>
      {routine.draft ? (
        <ItemFooter>
          <DraftNote className="w-full" />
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
    default:
      return "Routine";
  }
}

const READING = { running: "Reading…", done: "Read", refused: "Not read" };

const LABELS: Record<Action, Partial<Record<SettingsChangeState, string>>> = {
  get: READING,
  test_result: READING,
  draft: { running: "Drafting", done: "Drafted", refused: "Not drafted" },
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
  const view = action === "change" ? changeViewOf(output) : undefined;
  const drafted = Boolean(routine) && reading?.outcome !== "notRoutine";
  // A description that made nothing reads "Not drafted", never a green "Drafted" over "Nothing drafted".
  const shownState: SettingsChangeState =
    action === "draft" && done && !drafted ? "refused" : state;
  const lead = !done ? undefined : (
    <div className="flex flex-col gap-2">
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
