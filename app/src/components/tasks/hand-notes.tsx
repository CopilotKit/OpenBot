import type {
  DelegateResult,
  TaskActionResult,
} from "@openbot/shared/orchestration";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import {
  IconArrowRight,
  IconCheck,
  IconClock,
  IconCornerDownRight,
  IconHistory,
  IconMessageQuestion,
  IconRepeat,
  IconShieldX,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { useWorkDock } from "@/lib/requests/drawn-once";

/*
 * THE LINES UNDER A TASK'S ROW THAT SAY WHAT A DELEGATE OR A FOLLOW-UP DID TO IT, drawn from the
 * tool's result, so a reload draws the same:
 *
 * - a message sent twice (a double click, a retry after a lost receipt) started nothing new: "Already
 *   started from this message", the same task, quietly;
 * - "Check again with today's data" is a new task linked to the old result: "Checks again: <title>",
 *   a way into the earlier task's thread;
 * - a follow-up says when the task reads it: at the step under way, before its next step, once the
 *   person answers the question it waits on (which stays open, in the dock), or as its next turn; and
 *   what it withdrew: approvals of the task that the change replaced, and a retry that sent nothing
 *   again.
 */

/** One quiet line under a row: an icon, the words, and at most one thing to do. */
export function HandNote({
  icon,
  children,
  action,
  slot,
}: {
  icon: ReactNode;
  children: ReactNode;
  action?: ReactNode;
  slot: string;
}) {
  return (
    <div
      className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 ps-0.5 text-12.5 text-muted-foreground leading-[1.35] tracking-[-0.005em]"
      data-slot={slot}
    >
      <span className="flex min-w-0 items-start gap-1.5 [&>svg]:mt-px [&>svg]:size-3.5 [&>svg]:shrink-0">
        {icon}
        <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
      </span>
      {action}
    </div>
  );
}

/** What a delegate says beyond the task's row: started already, or checking an earlier result again. */
export function DelegateNotes({ started }: { started: DelegateResult | null }) {
  if (!started) return null;
  return (
    <>
      {started.follows ? (
        <HandNote icon={<IconHistory aria-hidden />} slot="hand-follows">
          Checks again:{" "}
          <Link
            className="font-[505] text-foreground underline decoration-border underline-offset-2 hover:decoration-current focus-visible:rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            params={{ channelId: started.follows.channelId }}
            to="/channel/$channelId"
          >
            {started.follows.title}
          </Link>
        </HandNote>
      ) : null}
      {started.alreadyStarted ? (
        <HandNote icon={<IconRepeat aria-hidden />} slot="hand-already-started">
          Already started from this message
        </HandNote>
      ) : null}
    </>
  );
}

const approvals = (count: number) =>
  count === 1 ? "1 approval" : `${count} approvals`;

/**
 * WHAT A REQUEST ASKS, ONCE, UNDER THE NOTE'S OWN WORDS. The note owns its lead ("Waits for your answer
 * to:"); what follows is the request's own question, from the request record the dock lists
 * (`BotRequest.subject`, what the dock heads it with), never a sentence about it. A follow-up's
 * `waitsOn.asks` is only for a request the dock doesn't list. Staging 347 drew "Waits for your answer
 * to: Waiting for your answer: …": the server filled `asks` with the task's own waiting line
 * (`next`), where the contract says what it asks (shared/orchestration.ts).
 */
export function waitsOnAsks(
  waitsOn: { asks: string },
  listed: { subject: string } | undefined,
): string {
  return listed?.subject ?? waitsOn.asks;
}

/** When the task reads what a follow-up passed on, and what the change withdrew. */
export function FollowUpNotes({ reached }: { reached: TaskActionResult }) {
  const dock = useWorkDock();
  const waitsOn = reached.waitsOn;
  const waiting =
    waitsOn && dock
      ? dock.requests.find(
          (request) =>
            request.source.kind === waitsOn.kind &&
            request.source.id === waitsOn.id,
        )
      : undefined;
  return (
    <div className="grid min-w-0 gap-0.5" data-slot="follow-up-notes">
      {reached.alreadySent ? (
        <HandNote
          icon={<IconCheck aria-hidden />}
          slot="follow-up-already-sent"
        >
          Already passed on. Nothing was sent twice.
        </HandNote>
      ) : reached.delivery === "next_step" ? (
        <HandNote
          icon={
            reached.tookEffect ? (
              <IconCheck aria-hidden />
            ) : (
              <IconClock aria-hidden />
            )
          }
          slot="follow-up-next-step"
        >
          <span data-took-effect={reached.tookEffect ? "" : undefined}>
            {reached.tookEffect
              ? "Read at the step it was on"
              : "It reads this before its next step"}
          </span>
        </HandNote>
      ) : reached.delivery === "after_answer" && waitsOn ? (
        <HandNote
          action={
            waiting && dock ? (
              <Button
                className="h-6 gap-1 px-2 text-12.5"
                onClick={() => dock.review(waiting.id)}
                size="xs"
                variant="secondary"
              >
                Answer it
                <IconArrowRight aria-hidden data-icon="inline-end" />
              </Button>
            ) : null
          }
          icon={<IconMessageQuestion aria-hidden />}
          slot="follow-up-after-answer"
        >
          Waits for your answer to:{" "}
          <span className="font-[505] text-foreground">
            {waitsOnAsks(waitsOn, waiting)}
          </span>
        </HandNote>
      ) : reached.delivery === "new_turn" ? (
        <HandNote
          icon={<IconCornerDownRight aria-hidden />}
          slot="follow-up-new-turn"
        >
          Started its next turn with this
        </HandNote>
      ) : null}
      {reached.withdrawn ? (
        <HandNote icon={<IconShieldX aria-hidden />} slot="follow-up-withdrawn">
          Withdrew {approvals(reached.withdrawn)}: the task changed
        </HandNote>
      ) : null}
    </div>
  );
}
