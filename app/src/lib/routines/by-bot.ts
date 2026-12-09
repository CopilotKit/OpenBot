import type { AgentProfile } from "@/lib/agents/queries";
import { relativeTime } from "@/lib/relative-time";
import { intervalLabel, type MergedRoutine, routineDoes } from "./merged";
import { conversationOpens } from "./queries";
import { lastRunLabel, scheduleWords } from "./words";

export type RowTone = "running" | "warning" | "muted" | "normal";

/** The one fact a row says about itself, and how loudly. */
export type RowFact = { text: string; tone: RowTone };

type BotName = Pick<AgentProfile, "id" | "name" | "avatarSeed">;

/** The Bot a row on the Routines page names, with its orb's seed. */
export type RowBot = {
  id: string;
  name: string;
  seed: string;
  /** Whether a Bot list knows this Bot; false for "A Bot", one only a row names. */
  known: boolean;
};

/** Whether a row is working at this moment. A goal is running when a routine that runs it is. */
export function isRunning(row: MergedRoutine): boolean {
  switch (row.kind) {
    case "routine":
      return (
        row.routine.lastRun !== null && row.routine.lastRun.status === null
      );
    case "goal":
      return row.routines.some(
        (routine) =>
          routine.lastRun !== null && routine.lastRun.status === null,
      );
    case "check-in":
      return row.checkIn.lastStatus === "running";
  }
}

export function rowName(row: MergedRoutine): string {
  switch (row.kind) {
    case "routine":
      return row.routine.title ?? routineDoes(row.routine);
    case "goal":
      return row.goal.title;
    case "check-in":
      return row.checkIn.subject || "Everything it reads";
  }
}

/** What went wrong with a row last time, if anything did. */
function warning(row: MergedRoutine): string | null {
  switch (row.kind) {
    case "routine": {
      const status = row.routine.lastRun?.status;
      if (status === "failed" || status === "skipped")
        return lastRunLabel(row.routine.lastRun).text;
      return row.routine.conversation.gone
        ? "Its conversation was deleted"
        : null;
    }
    case "goal":
      return null;
    case "check-in":
      return row.checkIn.lastStatus === "error"
        ? "Couldn't check last time"
        : null;
  }
}

/** The row's own words for being switched off: paused, or for a goal, completed too. */
function off(row: MergedRoutine): string | null {
  switch (row.kind) {
    case "routine":
      return row.routine.enabled ? null : "Paused";
    case "goal":
      if (row.goal.status === "completed") return "Completed";
      return row.goal.status === "paused" ? "Paused" : null;
    case "check-in":
      return row.checkIn.enabled ? null : "Paused";
  }
}

/** Whether a row is switched off: paused, or for a goal, completed too. */
export function isOff(row: MergedRoutine): boolean {
  return off(row) !== null;
}

/**
 * The one fact a row says, the first of these that applies: running, a warning, off, and otherwise
 * when it starts. `goalStarts` is a goal's starts in words, which only the caller has read.
 */
export function rowFact(
  row: MergedRoutine,
  goalStarts: string | null,
): RowFact {
  if (isRunning(row)) return { text: "Running now", tone: "running" };
  const problem = warning(row);
  if (problem) return { text: problem, tone: "warning" };
  const paused = off(row);
  if (paused) return { text: paused, tone: "muted" };
  switch (row.kind) {
    case "routine":
      return { text: scheduleWords(row.routine), tone: "normal" };
    case "goal":
      return { text: goalStarts ?? "", tone: "normal" };
    case "check-in":
      return {
        text: `Checks ${intervalLabel(row.checkIn.intervalMinutes).toLowerCase()}`,
        tone: "normal",
      };
  }
}

/** When a row starts next, or null when nothing is set to start it. */
function nextStart(row: MergedRoutine): number | null {
  switch (row.kind) {
    case "routine":
      return row.routine.enabled ? Date.parse(row.routine.nextRunAt) : null;
    case "check-in":
      return row.checkIn.enabled ? Date.parse(row.checkIn.nextRunAt) : null;
    case "goal": {
      const starts = row.routines
        .filter((routine) => routine.enabled)
        .map((routine) => Date.parse(routine.nextRunAt));
      return starts.length ? Math.min(...starts) : null;
    }
  }
}

/**
 * When a row runs next, in plain words ("Next run in 3 hours", "Next run tomorrow"), or null when the
 * app doesn't know: paused, running, a goal nothing schedules, or a start already due that the server
 * has not picked up yet.
 */
export function nextRunWords(
  row: MergedRoutine,
  now: Date = new Date(),
): string | null {
  if (isRunning(row) || isOff(row)) return null;
  const start = nextStart(row);
  if (start === null || !Number.isFinite(start) || start <= now.getTime())
    return null;
  return `Next run ${relativeTime(new Date(start).toISOString(), now)}`;
}

/** Running; warning; enabled with a start; goals with no start; off, paused or completed. */
function band(row: MergedRoutine): number {
  if (isRunning(row)) return 0;
  if (warning(row)) return 1;
  if (off(row)) return 4;
  return nextStart(row) === null ? 3 : 2;
}

/** The rows in the Routines page's order: the five bands of `band`, ties kept in their order. */
export function sortedRows(rows: readonly MergedRoutine[]): MergedRoutine[] {
  return rows
    .map((row, index) => ({
      row,
      index,
      band: band(row),
      start: nextStart(row),
    }))
    .sort(
      (a, b) =>
        a.band - b.band ||
        (a.band === 2 ? (a.start ?? 0) - (b.start ?? 0) : 0) ||
        a.index - b.index,
    )
    .map(({ row }) => row);
}

/**
 * One Bot's routines that are running or lined up to start, in the Routines page's order: running
 * first, then those with a warning, then by when they next start. Paused and completed ones, and
 * goals nothing starts but asking, are left out. What a Bot's page shows under Routines.
 */
export function runningAndScheduled(
  rows: readonly MergedRoutine[],
  botId: string,
): MergedRoutine[] {
  return sortedRows(
    rows.filter(
      (row) =>
        row.agentId === botId &&
        !isOff(row) &&
        (isRunning(row) || nextStart(row) !== null),
    ),
  );
}

/**
 * Every row, each with its Bot, as the Routines page lists them: one list across the person's Bots,
 * in the five bands of `band`, ties kept in the order the rows came in. A Bot in `shown` or `hidden`
 * names its rows; any other Bot a row names (one shared with the person, or deleted) is "A Bot",
 * which the page reads on its own. Right after a hide or an unhide a Bot can be in both lists for a
 * moment: it is the same Bot either way.
 */
export function routinesWithBots(
  rows: readonly MergedRoutine[],
  shown: readonly BotName[],
  hidden: readonly BotName[],
): { row: MergedRoutine; bot: RowBot }[] {
  const bots = new Map<string, RowBot>(
    [...hidden, ...shown].map((bot) => [
      bot.id,
      { id: bot.id, name: bot.name, seed: bot.avatarSeed, known: true },
    ]),
  );
  return sortedRows(rows).map((row) => ({
    row,
    bot: bots.get(row.agentId) ?? {
      id: row.agentId,
      name: "A Bot",
      seed: row.agentId,
      known: false,
    },
  }));
}

/** How loudly a chip on a routine's card speaks: `muted` while the routine is switched off. */
export type ChipTone = "normal" | "running" | "warning" | "muted";

/**
 * One fact on a routine's card, as a chip: its conversation, its last run, its progress, its next
 * run. `conversation` is the conversation the chip opens, where it opens one.
 */
export type RowChip = {
  key: string;
  text: string;
  tone: ChipTone;
  conversation?: string;
};

/** A routine's last run, as its chip says it: running, a warning, or quiet. */
function lastRunChip(
  lastRun: Parameters<typeof lastRunLabel>[0],
  now: Date,
): RowChip {
  const status = lastRun?.status;
  return {
    key: "last-run",
    text: lastRunLabel(lastRun, now).text,
    tone:
      lastRun !== null && status === null
        ? "running"
        : status === "failed" || status === "skipped"
          ? "warning"
          : "normal",
  };
}

/** A check-in's last look, as its chip says it. */
function lastCheckChip(
  checkIn: Extract<MergedRoutine, { kind: "check-in" }>["checkIn"],
  now: Date,
): RowChip {
  const run = checkIn.lastRun;
  if (checkIn.lastStatus === "running" || run?.outcome === "running")
    return { key: "last-run", text: "Running now", tone: "running" };
  if (checkIn.lastStatus === "error" || run?.outcome === "failed")
    return {
      key: "last-run",
      text: "Couldn't check last time",
      tone: "warning",
    };
  if (!run)
    return { key: "last-run", text: "Hasn't checked yet", tone: "normal" };
  const when = relativeTime(run.startedAt, now);
  return run.outcome === "skipped"
    ? { key: "last-run", text: `Skipped ${when}`, tone: "warning" }
    : { key: "last-run", text: `Checked ${when}`, tone: "normal" };
}

/**
 * The chips a routine's card carries after its Bot's, in this order: where it posts (a routine's
 * conversation), how its last run went (or a goal's progress), and when it runs next. A routine
 * that is switched off says the same, quietly; a warning stays a warning, since it still needs a
 * look. `on` is where the card's switch stands, which a press changes before the read does.
 */
export function rowChips(
  row: MergedRoutine,
  on: boolean,
  now: Date = new Date(),
): RowChip[] {
  const chips: RowChip[] = [];
  switch (row.kind) {
    case "routine": {
      const { conversation } = row.routine;
      if (conversation.gone)
        chips.push({
          key: "conversation",
          text: "Conversation deleted",
          tone: "warning",
        });
      else if (conversationOpens(row.routine))
        chips.push({
          key: "conversation",
          text: conversation.title ?? "Untitled conversation",
          tone: "normal",
          conversation: conversation.id,
        });
      chips.push(lastRunChip(row.routine.lastRun, now));
      break;
    }
    case "goal":
      if (isRunning(row))
        chips.push({ key: "last-run", text: "Running now", tone: "running" });
      if (row.goal.progress && row.goal.status !== "completed")
        chips.push({
          key: "progress",
          text: row.goal.progress,
          tone: "normal",
        });
      break;
    case "check-in":
      chips.push(lastCheckChip(row.checkIn, now));
      break;
  }
  const next = on ? nextRunWords(row, now) : null;
  if (next) chips.push({ key: "next-run", text: next, tone: "normal" });
  return on
    ? chips
    : chips.map((chip) =>
        chip.tone === "warning" ? chip : { ...chip, tone: "muted" },
      );
}
