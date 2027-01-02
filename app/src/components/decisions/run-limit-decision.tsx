import { type ReactNode, useId, useState } from "react";
import { GalleryMarkdown } from "@/components/gallery/markdown";
import {
  IconCircle,
  IconCircleCheck,
  IconPlayerPause,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import type { PauseChoice, RunPausedArgs } from "@/lib/copilot/run-paused";
import {
  PAUSE_ANSWERS,
  PAUSE_HEADINGS,
  PAUSE_ORDER,
  PAUSE_REPEATED_LABEL,
  pauseMeta,
} from "@/lib/copilot/run-paused-words";
import { edgeFades } from "@/lib/edge-fades";
import { type Failure, failureSaid } from "@/lib/load-failure";

/**
 * "KEEP GOING?", in the new design (the design's `limitCard`, prototype 11140): a run that paused at
 * its limit asks what to do. How far it got and why it stopped, the progress check's heading and
 * summary, then the answers as a real radio group, each saying what it does, the one the verdict
 * points to picked to start with, and one button in the Bot's colour named for the one picked.
 *
 * Answered, it keeps its heading and says how it ended in one line (`answer`).
 */
export function RunLimitDecision({
  args,
  answer,
  disabled,
  error,
  headingId,
  onAnswer,
  secondary,
  sending,
}: {
  args: RunPausedArgs;
  /** The heading's id, where something around it focuses it by id (the request dock does). */
  headingId?: string;
  /** Once the wait is over: how it ended, in words. */
  answer?: { label: string; choice?: string };
  disabled: boolean;
  error?: Failure | null | undefined;
  onAnswer: (choice: PauseChoice) => void;
  /** Beside the button: Look at it, where the card is drawn outside its conversation. */
  secondary?: ReactNode;
  sending: boolean;
}) {
  const order = PAUSE_ORDER[args.verdict];
  const [picked, setPicked] = useState<PauseChoice>(order[0] ?? "keep_going");
  const name = useId();
  const found = args.verdict === "found" ? args.found?.trim() : undefined;
  const repeated =
    args.verdict === "looping" ? args.repeated?.trim() : undefined;
  return (
    <div className="run-limit">
      <div className="run-limit-meta">
        <IconPlayerPause aria-hidden />
        {pauseMeta(args)}
      </div>
      <h3 id={headingId} tabIndex={-1}>
        {PAUSE_HEADINGS[args.verdict]}
      </h3>
      {/* Each part that can scroll where room is short (the dock) fades at an edge with more. How far
          it got is in the run's own words, drawn as the chat draws a Bot's reply. */}
      {args.summary ? (
        <div className="run-limit-said" ref={edgeFades}>
          <GalleryMarkdown className="card-words">
            {args.summary}
          </GalleryMarkdown>
        </div>
      ) : null}
      {found ? (
        <section
          aria-label="What it found"
          className="run-limit-found"
          ref={edgeFades}
        >
          <GalleryMarkdown className="text-sm">{found}</GalleryMarkdown>
        </section>
      ) : null}
      {repeated ? (
        <dl className="run-limit-found" ref={edgeFades}>
          <dt className="text-muted-foreground text-xs">
            {PAUSE_REPEATED_LABEL}
          </dt>
          <dd className="mt-0.5 break-words">{repeated}</dd>
        </dl>
      ) : null}
      {answer ? (
        <p className="run-limit-answer" role="status">
          {answer.choice ? (
            <>
              {answer.label}: <b>{answer.choice}</b>
            </>
          ) : (
            answer.label
          )}
        </p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!disabled && !sending) onAnswer(picked);
          }}
        >
          <fieldset
            className="run-limit-options"
            disabled={disabled || sending}
          >
            <legend className="sr-only">Next step</legend>
            {order.map((choice) => (
              <label key={choice}>
                <input
                  checked={picked === choice}
                  className="peer sr-only"
                  name={name}
                  onChange={() => setPicked(choice)}
                  type="radio"
                  value={choice}
                />
                <span>
                  <b>{PAUSE_ANSWERS[choice].label}</b>
                  <small>{PAUSE_ANSWERS[choice].description}</small>
                </span>
                {picked === choice ? (
                  <IconCircleCheck aria-hidden />
                ) : (
                  <IconCircle aria-hidden />
                )}
              </label>
            ))}
          </fieldset>
          <div className="run-limit-choices">
            <Button
              aria-busy={sending || undefined}
              disabled={disabled || sending}
              type="submit"
              variant="bot"
            >
              {PAUSE_ANSWERS[picked].label}
            </Button>
            {secondary}
          </div>
          {error ? <p role="alert">{failureSaid(error)}</p> : null}
        </form>
      )}
    </div>
  );
}
