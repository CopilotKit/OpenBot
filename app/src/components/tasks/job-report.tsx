import type { TaskReportShape } from "@openbot/shared/orchestration";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { IconPlayerStop, MessageToolIcon } from "@/components/icons";
import { taskQueryOptions } from "@/lib/tasks/queries";

/*
 * A JOB'S REPORT IN THE NEW DESIGN, as a reply of its own (the design's "Deliver each materially new
 * update in its own incoming bubble"): its words in the incoming bubble as they came (led by the
 * job's subject on a bold line only where another job of the conversation ran at the same time),
 * and in the reply's tools the quiet way into
 * the job's subthread (`InspectWork`, the design's `.quietThread`). A Stop is two such replies: the
 * receipt the moment the Stop was accepted, then what stopped and what already happened
 * (`StopReceipt`). Everything is read from the message (its id and words) and the job's own read, so
 * a reload, or the server correcting a Stop's outcome in place, draws the same.
 *
 * The words here are OpenBot's own and app-local until OpenBot Mobile shows them too.
 */

/** The action's visible name where a finger presses it (the design's `threadShort`). */
export const SUBTHREAD_LABEL = "Subthread";
/** What Inspect work's tooltip says beside the bubble: what it does, and which job. */
export const inspectWorkHint = (title: string) => `Inspect work: ${title}`;
/**
 * The name Inspect work is read by. It starts with the words a finger sees on it, and holds the
 * tooltip's, so a person who says what they see, or hears it read, finds the same control (WCAG
 * 2.5.3, label in name: https://www.w3.org/WAI/WCAG22/Understanding/label-in-name.html).
 */
export const inspectWorkLabel = (title: string) =>
  `${SUBTHREAD_LABEL}: ${inspectWorkHint(title)}`;

/**
 * A finished job's Inspect work, among its report's tools: the design's quiet Subthread action, a
 * 29px square with its 16px glyph beside the bubble, 44px to a finger with its "Subthread" label on
 * the floating tray (reply-line.css). It opens the job's subthread, where its work is. Shown as the
 * reply's other tools are: under the pointer, for the keyboard, and after a tap.
 *
 * Drawn once the job's read says where its subthread is, and named by that record's title (the
 * words may not name the job); a job this OpenBot has no record of has no subthread to open, so
 * nothing is drawn.
 */
export function InspectWork({ taskId }: { taskId: string }) {
  const task = useQuery(taskQueryOptions(taskId));
  const to = task.data?.channelId;
  if (!to || !task.data) return null;
  const label = inspectWorkLabel(task.data.title);
  return (
    <Link
      aria-label={label}
      className="inline-flex size-[26px] min-w-[26px] shrink-0 items-center justify-center gap-px rounded-md p-0 text-soft leading-none outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground focus-visible:ring-3 focus-visible:ring-ring tap:size-11 tap:min-w-11 [&_svg]:size-4 [&_svg]:shrink-0"
      data-slot="quiet-thread"
      params={{ channelId: to }}
      title={inspectWorkHint(task.data.title)}
      to="/channel/$channelId"
    >
      <MessageToolIcon.subthread aria-hidden />
      <span className="hidden" data-slot="quiet-thread-label">
        {SUBTHREAD_LABEL}
      </span>
    </Link>
  );
}

/** A Stop's two moments: its receipt (`received`), then what stopped and what already happened. */
export type StopReceiptState = "received" | "outcome";

/** The Stop receipt's state for a report of this shape, or null when it isn't a Stop's. */
export function stopReceiptState(
  shape: TaskReportShape | null,
): StopReceiptState | null {
  if (shape === "stop-received") return "received";
  if (shape === "stop") return "outcome";
  return null;
}

/**
 * What the Bot says about a job's Stop, in its reply bubble as the design has the Bot say it ("I got
 * your Stop…", then "I stopped the job. The draft is still here. No email went out."): the Stop mark
 * (the design's stopped-work glyph) on the first line, beside the words as they came. The words name
 * the job themselves where another job ran beside it, so no title is drawn over them. Named by the
 * job's own record for a screen reader, so it hears which job's Stop it is before the words.
 *
 * The words are the server's, from the write ledger's receipts: prose the design writes as prose, so
 * they stay as they were said rather than cut into a list on guessed sentence ends.
 */
export function StopReceipt({
  state,
  taskId,
  children,
}: {
  state: StopReceiptState;
  /** The job the Stop is about: its record names the receipt. */
  taskId: string;
  /** The words, as the reply draws them (`BotMarkdown`). */
  children: ReactNode;
}) {
  const task = useQuery(taskQueryOptions(taskId));
  const title = task.data?.title;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a reply in the transcript, not a form's fieldset; named by its job.
    <div
      aria-label={title || undefined}
      className="flex items-start gap-[7px]"
      data-slot="stop-receipt"
      data-state={state}
      role="group"
    >
      {/* As tall as the bubble's first line, so the mark sits on it whatever the type. */}
      <span
        aria-hidden="true"
        className="flex h-lh shrink-0 items-center text-soft"
        data-slot="stop-mark"
      >
        <IconPlayerStop className="size-4" />
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
