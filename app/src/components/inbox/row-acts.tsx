import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { IconHistory, IconPlayerStop } from "@/components/icons";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { inBackground } from "@/lib/in-background";
import { rowBot } from "@/lib/inbox/model";
import { failureSaid } from "@/lib/load-failure";
import {
  resolveTaskMutationOptions,
  stopTaskMutationOptions,
} from "@/lib/tasks/mutations";
import { tasksListKeys } from "@/lib/tasks-list/queries";
import { queryClient } from "@/query-client";

/*
 * THE ONE ANSWER A ROW TAKES ON ITS OWN LINE, where the design puts it there rather than under the row
 * (the prototype's task row, `showBot`): Reopen on a task marked done, and Stop on one its Bot is
 * working on. Each is the write every other screen sends for it (the Bot's Tasks tab, the task's own
 * card), and the list reads itself again once it lands. A task that couldn't finish, or was stopped,
 * takes its answers under the row instead (answer.tsx), behind Review, as the design's Inbox does.
 */

const settle = () =>
  inBackground(queryClient.invalidateQueries({ queryKey: tasksListKeys.all }));

/** What a task row offers on its line, or null: Reopen once done, Stop while it is worked on. */
export function taskAct(entry: TaskListEntry): "reopen" | "stop" | null {
  if (entry.kind !== "task") return null;
  if (entry.state === "done") return "reopen";
  if (entry.state === "being_handled") return "stop";
  return null;
}

/** The task a row stands for: its own id, as the server names it on the entry. */
export const taskIdOf = (entry: TaskListEntry) =>
  entry.taskId ?? entry.sourceId;

export function TaskAct({
  entry,
  act,
}: {
  entry: TaskListEntry;
  act: "reopen" | "stop";
}) {
  const resolve = useMutation({
    ...resolveTaskMutationOptions(queryClient),
    onSettled: settle,
  });
  const stop = useMutation({
    ...stopTaskMutationOptions(queryClient),
    onSettled: settle,
  });
  const busy = resolve.isPending || stop.isPending;
  const error = resolve.error ?? stop.error;
  const id = taskIdOf(entry);
  const label = act === "reopen" ? "Reopen" : "Stop";
  const Mark = act === "reopen" ? IconHistory : IconPlayerStop;
  return (
    <>
      <button
        aria-label={`${label} · ${entry.title}`}
        className="inbox-review-toggle"
        data-act={act}
        disabled={busy}
        onClick={() =>
          act === "reopen"
            ? resolve.mutate({ id, done: false })
            : stop.mutate(id)
        }
        type="button"
      >
        <Mark aria-hidden="true" className="inbox-toggle-mark" />
        <span>
          {resolve.isPending
            ? "Reopening…"
            : stop.isPending
              ? "Stopping…"
              : label}
        </span>
      </button>
      {error ? (
        <span className="inbox-act-error" role="alert">
          {failureSaid(error)}
        </span>
      ) : null}
    </>
  );
}

/**
 * Where a hand-off between Bots goes when it has no conversation: the Activity of the Bot it came from,
 * where the stalled hand-off is, as the old Tasks list's Open did (`AnswerHereRow`). Null for any other
 * entry, and for a hand-off that has its conversation, which opens there.
 */
export function handoffBot(entry: TaskListEntry) {
  if (entry.kind !== "handoff" || entry.conversationId) return null;
  return (
    entry.bots.find((bot) => bot.role === "origin") ?? rowBot(entry) ?? null
  );
}

/** A link to a Bot's Activity, drawn as whatever the row needs (its title, its Open). */
export function ActivityLink({
  botId,
  className,
  children,
  label,
}: {
  botId: string;
  className: string;
  children: ReactNode;
  label?: string;
}) {
  return (
    <Link
      {...(label ? { "aria-label": label } : {})}
      className={className}
      data-opens="activity"
      params={{ agentId: botId }}
      to="/bots/$agentId/activity"
    >
      {children}
    </Link>
  );
}
