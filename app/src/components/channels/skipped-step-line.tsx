import type { ReactNode } from "react";
import type { SkippedStep } from "@/lib/requests/skipped-step";
import { ToolLine } from "./tool-line";

/**
 * A step the Bot skipped for the person, on its own line: as its approval stands now, in the person's
 * words (lib/requests/skipped-step.ts).
 *
 * Waiting, it reads "Send message, not done yet" and opens to where it waits; allowed, it runs; done,
 * it reads as done ("Sent message"); declined or broken, it says so with why. Never the sentence the
 * Bot was answered with, which tells the model what to do next.
 */
export function SkippedStepLine({
  icon,
  attempted,
  past,
  detail,
  later,
}: {
  icon: ReactNode;
  /** What it was about to do: "Send message". */
  attempted: string;
  /** What it did, once done: "Sent message". */
  past: string;
  /** What it acted on, where its name says. */
  detail?: string;
  later: SkippedStep;
}) {
  const { state, reason } = later;
  // A refused or broken step's detail is its reason, in full, as every such line's is.
  const why = state === "refused" || state === "failed";
  const shownDetail = why ? (reason ?? detail) : detail;
  return (
    <div className="contents" data-skipped-step={state}>
      <ToolLine
        {...(shownDetail ? { detail: shownDetail } : {})}
        attempted={attempted}
        failed={state === "failed"}
        icon={icon}
        label={state === "done" ? past : attempted}
        notYet={state === "waiting" || state === "stopped"}
        refused={state === "refused"}
        running={state === "running"}
      >
        {!why && reason ? (
          <p className="text-muted-foreground text-sm">{reason}</p>
        ) : undefined}
      </ToolLine>
    </div>
  );
}
