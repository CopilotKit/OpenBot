/**
 * A line a Bot said about its work while it worked (a `progress` row, `toVisibleChatItems`): drawn
 * as the turn's steps are, quieter than its answer, and never as the answer itself. Inside the turn's
 * "Worked through" line it sits among the steps it introduced; where a turn has no such line, it
 * stands alone, still muted.
 */
export function ProgressLine({ text }: { text: string }) {
  return (
    <p
      data-slot="progress-line"
      className="text-muted-foreground text-sm leading-relaxed whitespace-pre-wrap break-words"
    >
      {text}
    </p>
  );
}
