import type { Task } from "./api";

const TASK_LABEL: Record<string, string> = {
  ready_for_review: "Ready for review",
  needs_input: "Needs input",
  failed: "Failed",
  working: "Working",
  resolved: "Resolved",
};

/** Top to bottom, as on the web: what to read, what to answer, what to retry. */
export const WAITS_ON_YOU = [
  "ready_for_review",
  "needs_input",
  "failed",
] as const;

const rank = (status: string) =>
  (WAITS_ON_YOU as readonly string[]).indexOf(status);
const waits = (status: string) => rank(status) >= 0;

/** The tasks that wait on the person, in the order they are listed, newest first within each. */
export function waitingTasks(tasks: readonly Task[]): Task[] {
  return tasks
    .filter((task) => waits(task.status))
    .sort(
      (a, b) =>
        rank(a.status) - rank(b.status) ||
        Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );
}

/**
 * A task card's second line: the Bot, and where the task stands. A status a newer server sends that
 * this app doesn't know leaves the Bot's name alone.
 */
export function taskLine(botName: string, status: string): string {
  const label = TASK_LABEL[status];
  return label ? `${botName} · ${label}` : botName;
}
