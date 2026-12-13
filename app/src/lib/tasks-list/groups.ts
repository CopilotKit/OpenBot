import type {
  MorningBrief,
  MorningBriefEntry,
  TaskListEntry,
  TaskListState,
} from "@/lib/api/generated/model";

/*
 * ONE RULE FOR WHAT NEEDS THE PERSON. Every surface that says how many things need the person, or
 * lists them, groups by this: the Chief of Staff's Tasks tab, the Bots page's strip and the morning
 * brief's card. An entry needs the person only while its state on the Tasks list is `needs_you`; once
 * it is done, or gone from the list, it is Done, and once a Bot is on it, it is Being handled. Each
 * surface counts the entries of a group, never a number of its own, so the headline, the names under
 * it and "and N more" always add up, and no surface counts a finished thing as waiting.
 */

export type TaskListGroup = "needs_you" | "being_handled" | "done";

/** The group an entry in this state sits in. Gone from the list (null) is Done: it no longer waits. */
export function groupOf(state: TaskListState | null): TaskListGroup {
  if (state === "needs_you") return "needs_you";
  if (state === "being_handled") return "being_handled";
  return "done";
}

export type Grouped<T> = {
  needsYou: T[];
  beingHandled: T[];
  done: T[];
  /** Of those that need the person, how many can't wait. */
  now: number;
};

function group<T>(
  entries: T[],
  state: (entry: T) => TaskListState | null,
  speed: (entry: T) => string,
): Grouped<T> {
  const grouped: Grouped<T> = {
    needsYou: [],
    beingHandled: [],
    done: [],
    now: 0,
  };
  for (const entry of entries) {
    const into = groupOf(state(entry));
    if (into === "needs_you") {
      grouped.needsYou.push(entry);
      if (speed(entry) === "now") grouped.now += 1;
    } else if (into === "being_handled") grouped.beingHandled.push(entry);
    else grouped.done.push(entry);
  }
  return grouped;
}

/** The Tasks list, grouped as its tab shows it; the strip and the tab count these. */
export function groupTasksList(
  entries: TaskListEntry[],
): Grouped<TaskListEntry> {
  return group(
    entries,
    (entry) => entry.state,
    (entry) => entry.speed,
  );
}

/**
 * A morning brief's entries, grouped by where each stands on the Tasks list now: one the person
 * finished since the brief is Done, not still counted under Needs you.
 *
 * `current` is the entry on the list that stands for the same work now, which is not always the entry
 * the brief named: while a task's run asks the person something, the list shows the approval or
 * question it asks in the task's place, and `current` is that one. So a task waiting on the
 * person's answer is Needs you here as it is on the Tasks list, and only work nothing on the list
 * stands for any more (`current` null) is Done.
 */
export function groupBrief(
  brief: Pick<MorningBrief, "needsYou" | "beingHandled">,
): Grouped<MorningBriefEntry> {
  return group(
    [...brief.needsYou, ...brief.beingHandled],
    (entry) => entry.current?.state ?? null,
    (entry) => entry.current?.speed ?? entry.speed,
  );
}

/**
 * The entry on the Tasks list that stands now for the work a card named by its list id, or null when
 * nothing does: the entry itself while it is listed; for a task the list no longer shows as itself,
 * what its run asks the person (an approval or a question whose `taskId` is the task's; a card asked
 * in a task's own conversation keeps the task itself listed), Needs you first, in the list's order. The same rule the server reads a morning brief's `current`
 * by (api/openapi/tasks.yaml), for the cards that read the list themselves (a look's card).
 */
export function standingFor(
  entryId: string,
  list: readonly TaskListEntry[],
): TaskListEntry | null {
  const itself = list.find((entry) => entry.id === entryId);
  if (itself) return itself;
  if (!entryId.startsWith("task:")) return null;
  const taskId = entryId.slice("task:".length);
  const asks = list.filter((entry) => entry.taskId === taskId);
  return asks.find((entry) => entry.state === "needs_you") ?? asks[0] ?? null;
}

/** How a count of what needs the person is said, everywhere. */
export function needsYouSaid(count: number): string {
  return count === 1 ? "1 thing needs you" : `${count} things need you`;
}
