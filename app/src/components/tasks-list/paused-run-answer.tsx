import type { UseMutationResult } from "@tanstack/react-query";
import { RunPausedCard } from "@/components/decisions/run-paused-card";
import type { PauseChoice } from "@/lib/copilot/run-paused";
import { type PausedEntry, pausedArgsOf } from "@/lib/tasks-list/paused-run";
import type { PausedRunOutcome } from "@/lib/tasks-list/mutations";

/** The answer's mutation, held by the row so what was answered outlives the card folding away. */
export type PausedRunAnswering = UseMutationResult<
  PausedRunOutcome,
  Error,
  { id: string; choice: PauseChoice }
>;

/**
 * A paused run's card, opened under its row on the Tasks list: the same card its conversation draws
 * (`RunPausedCard`), so the person reads how far it got and what it found before they choose, as the
 * leaders have them open a paused task to answer it. Keep going and Stop here are its answers
 * (answerPausedRun); Look at it opens the conversation, where there is one.
 *
 * Its answer settles in place: kept going or stopped; answered already somewhere else (and how); or
 * nothing left to carry on. The row leaves the list on its next read.
 */
export function PausedRunAnswer({
  entry,
  answering,
}: {
  entry: PausedEntry;
  answering: PausedRunAnswering;
}) {
  const outcome = answering.data;
  return (
    <RunPausedCard
      answered={outcome?.kind === "taken" ? outcome.choice : undefined}
      args={pausedArgsOf(entry)}
      conversationId={entry.conversationId ?? undefined}
      error={answering.error}
      onAnswer={(choice) =>
        answering.mutate({ id: entry.pausedRun.id, choice })
      }
      sending={answering.isPending}
      settled={outcome && outcome.kind !== "taken" ? outcome : undefined}
    />
  );
}
