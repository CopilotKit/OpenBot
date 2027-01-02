import { TOLD_IT } from "@openbot/shared/orchestration";
import { formatDateTime } from "@openbot/shared/time-text";
import { useEffect } from "react";
import { IconCornerDownRight } from "@/components/icons";
import { relativeTimeShort } from "@/lib/relative-time";
import { taskKeys } from "@/lib/tasks/queries";
import { queryClient } from "@/query-client";

/*
 * What the person told a task directly in its thread, said back in the conversation that started
 * it: one short line.
 *
 * A person can open a task's thread and type into it, and the conversation that asked for the work
 * would otherwise go on describing the task as it was briefed. So the latest thing they told it is
 * quoted, in their own words. One line, moved to the next thing they tell it, never a line for
 * each. Only a steer is shown: an answer to the task's own question, approval or sign-in request is
 * the task being answered, which its needs-you line already says.
 *
 * Drawn from the steer's own message, the one the server says in that conversation as the person
 * tells the task something, and where that message is (`latestSteers`, shared/orchestration.ts): so
 * it sits after what happened before it (a take-over's notice) and before what came after (the
 * task's result), live and after a reload.
 */

/** The line where a task's latest steer is in the conversation that asked. */
export function TaskSteer({ words, at }: { words: string; at?: string }) {
  const text = words.trim();
  if (!text) return null;
  return (
    <p
      className="mb-2 flex w-full max-w-md items-start gap-1.5 pr-1 pl-3 text-muted-foreground text-xs leading-relaxed"
      data-slot="task-steer"
    >
      <IconCornerDownRight
        aria-hidden="true"
        className="mt-0.5 size-3.5 shrink-0"
      />
      <span className="line-clamp-2 min-w-0 flex-1">
        <span className="font-medium text-foreground/80">{TOLD_IT}</span>{" "}
        <q className="text-foreground/80">{text}</q>
      </span>
      {at ? (
        <time
          className="shrink-0 tabular-nums"
          dateTime={at}
          title={formatDateTime(at)}
        >
          {relativeTimeShort(at)}
        </time>
      ) : null}
    </p>
  );
}

/**
 * A steer landed in this conversation: its task is read again, so its card says what the person
 * just told it. Draws nothing.
 */
export function SteerLanded({ taskId }: { taskId: string }) {
  useEffect(() => {
    // A task this OpenBot has no such task for is never asked about again (`taskQueryOptions`).
    if (queryClient.getQueryData(taskKeys.one(taskId)) === null) return;
    // A read already under way (the card's own, as the conversation opens) is joined, never doubled.
    void queryClient.invalidateQueries(
      { queryKey: taskKeys.one(taskId), exact: true },
      { cancelRefetch: false },
    );
  }, [taskId]);
  return null;
}
