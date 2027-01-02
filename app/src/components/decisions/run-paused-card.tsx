import { Link } from "@tanstack/react-router";
import {
  type DecisionAnswer,
  DecisionCard,
} from "@/components/decisions/decision-card";
import { GalleryFrame } from "@/components/gallery/frame";
import { GalleryMarkdown } from "@/components/gallery/markdown";
import { Button } from "@/components/ui/button";
import type {
  PauseChoice,
  PauseVerdict,
  RunPausedArgs,
} from "@/lib/copilot/run-paused";
import {
  PAUSE_ANSWERED,
  PAUSE_ANSWERED_BEFORE,
  PAUSE_ANSWERED_BEFORE_LINE,
  PAUSE_ANSWERS,
  PAUSE_GONE,
  PAUSE_GONE_LINE,
  PAUSE_HEADINGS,
  PAUSE_NOT_ANSWERED,
  PAUSE_NOT_ANSWERED_LINE,
  PAUSE_ORDER,
  PAUSE_REPEATED_LABEL,
  pausedAfter,
} from "@/lib/copilot/run-paused-words";
import { useToolPlace } from "@/lib/copilot/tool-place";
import type { Failure } from "@/lib/load-failure";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { useAnswerSurface } from "@/lib/requests/drawn-once";
import { RunLimitDecision } from "./run-limit-decision";

/**
 * The card a run nobody was watching draws when it pauses at its limit and asks the person what to do
 * (`openbot_run_paused`, see lib/copilot/run-paused.ts).
 *
 * THE APPROVAL CARD, ASKING THIS. Drawn by `DecisionCard`, the card every other wait on the person is
 * drawn with (a Bot's approval or question, OpenBot asking before a Bot uses an app), so it reads as
 * the same thing: its heading, a line under it, what the person needs to decide, the two answers as
 * rows saying what each does, and one button named for the one picked. Answered, it folds into one line.
 *
 * WHAT THE CHECK FOUND LEADS. The heading is the progress check's verdict, as ChatGPT's agent pairs
 * its pause with a progress summary: still getting somewhere ("Keep going?"), done enough to use
 * ("Here's what I found", with the results), or going round in circles ("Something's wrong", with
 * what it kept doing). The answer the verdict points to is the one picked to start with.
 */

/** Where the person's answer stands. `none`: the wait is over with no choice, as when they wrote instead. */
export type PauseAnswered = PauseChoice | "none";

/**
 * A wait closed by something other than this card's answer, as the Tasks list learns when it answers:
 * answered somewhere else first (with how, when it was a choice), or nothing left to carry on.
 */
export type PauseSettled =
  | { kind: "before"; choice: PauseChoice | null }
  | { kind: "gone" };

/** The folded line the card shows once its wait is over, by how it ended. */
function answerLine(
  answered: PauseAnswered | undefined,
  settled: PauseSettled | undefined,
): DecisionAnswer | undefined {
  if (settled?.kind === "gone")
    return {
      label: PAUSE_GONE,
      choice: PAUSE_GONE_LINE,
      tone: "neutral",
      unchosen: true,
    };
  if (settled?.kind === "before")
    return settled.choice
      ? {
          label: PAUSE_ANSWERED_BEFORE,
          choice: PAUSE_ANSWERS[settled.choice].label,
          tone: "neutral",
        }
      : {
          label: PAUSE_ANSWERED_BEFORE,
          choice: PAUSE_ANSWERED_BEFORE_LINE,
          tone: "neutral",
          unchosen: true,
        };
  if (answered === "keep_going")
    return {
      label: PAUSE_ANSWERED.keep_going,
      choice: PAUSE_ANSWERS.keep_going.label,
      tone: "positive",
    };
  if (answered === "stop")
    return {
      label: PAUSE_ANSWERED.stop,
      choice: PAUSE_ANSWERS.stop.label,
      tone: "neutral",
    };
  if (answered === "none")
    return {
      label: PAUSE_NOT_ANSWERED,
      choice: PAUSE_NOT_ANSWERED_LINE,
      tone: "neutral",
      unchosen: true,
    };
  return undefined;
}

export function RunPausedCard({
  args,
  answered,
  settled,
  onAnswer,
  sending = false,
  error,
  conversationId,
}: {
  args: RunPausedArgs;
  /** Set once the wait is over. */
  answered?: PauseAnswered;
  /** Set when the wait was closed by something other than this card's answer. */
  settled?: PauseSettled;
  /** Sends the answer; absent while the card can't answer yet. */
  onAnswer?: (choice: PauseChoice) => void;
  sending?: boolean;
  error?: Failure | null;
  /** The conversation the run is in, when the card is drawn outside it: adds Look at it. */
  conversationId?: string;
}) {
  const title = PAUSE_HEADINGS[args.verdict];
  const redesign = useRedesignDrawn();
  /*
   * Where the dock lists this pause, the dock alone offers Keep going and Stop (`answerSurface`):
   * the card is drawn as the decision card leads to the dock, never as a second live radio group.
   */
  const toolCallId = useToolPlace()?.toolCallId;
  const inDock =
    useAnswerSurface(!answered && !settled ? toolCallId : null).surface ===
    "dock";
  const lookAtIt = conversationId ? (
    <Button
      render={
        <Link params={{ channelId: conversationId }} to="/channel/$channelId" />
      }
      variant="outline"
    >
      Look at it
    </Button>
  ) : null;
  // The new design: the design's "Keep going?" card, its answers a radio group.
  if (redesign && !inDock) {
    const answer = answerLine(answered, settled);
    return (
      <section
        aria-label={title}
        data-answered={settled?.kind ?? answered}
        data-reason={args.reason}
        data-slot="run-paused-card"
        data-verdict={args.verdict}
      >
        <RunLimitDecision
          args={args}
          disabled={!onAnswer}
          error={error}
          onAnswer={(choice) => onAnswer?.(choice)}
          secondary={lookAtIt}
          sending={sending}
          {...(answer
            ? {
                answer: {
                  label: answer.label,
                  ...(answer.choice ? { choice: answer.choice } : {}),
                },
              }
            : {})}
        />
      </section>
    );
  }
  return (
    <section
      aria-label={title}
      data-answered={settled?.kind ?? answered}
      data-reason={args.reason}
      data-slot="run-paused-card"
      data-verdict={args.verdict}
    >
      <DecisionCard
        answer={answerLine(answered, settled)}
        caption={pausedAfter(args)}
        error={error}
        onSubmit={(value) => onAnswer?.(value as PauseChoice)}
        options={PAUSE_ORDER[args.verdict].map((choice) => ({
          value: choice,
          ...PAUSE_ANSWERS[choice],
        }))}
        secondary={lookAtIt}
        disabled={!onAnswer}
        submitting={sending}
        title={title}
      >
        <PauseBody args={args} />
      </DecisionCard>
    </section>
  );
}

/** What the person needs to decide: the one-line summary, and what it found or kept doing. */
function PauseBody({ args }: { args: RunPausedArgs }) {
  const found = args.verdict === "found" ? args.found?.trim() : undefined;
  const repeated =
    args.verdict === "looping" ? args.repeated?.trim() : undefined;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{args.summary}</p>
      {found ? (
        <section
          aria-label="What it found"
          className="rounded-lg bg-muted/60 px-3 py-2"
        >
          <GalleryMarkdown className="text-sm">{found}</GalleryMarkdown>
        </section>
      ) : null}
      {repeated ? (
        <dl className="rounded-lg bg-muted/60 px-3 py-2 text-sm">
          <dt className="text-muted-foreground text-xs">
            {PAUSE_REPEATED_LABEL}
          </dt>
          <dd className="mt-0.5 break-words">{repeated}</dd>
        </dl>
      ) : null}
    </div>
  );
}

/** The card while the harness's call is still arriving: its heading once known, nothing to answer. */
export function RunPausedArriving({ verdict }: { verdict?: PauseVerdict }) {
  return (
    <GalleryFrame title={verdict ? PAUSE_HEADINGS[verdict] : "Pausing…"}>
      <p className="text-muted-foreground text-sm">Checking how far it got…</p>
    </GalleryFrame>
  );
}
