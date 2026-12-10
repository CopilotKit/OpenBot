import { statusWash } from "@/components/ui/status-tint";

/**
 * Visible component refusal, using the same blocked-action semantics as computer policy refusals.
 */
export function RefusedCard({
  title,
  reason,
}: {
  /** The component's own title where we know it, so a person is not shown a tool name. */
  title: string;
  reason: string;
}) {
  return (
    <div
      data-slot="gallery-frame"
      className={`my-2 w-full max-w-2xl rounded-lg border border-destructive/30 p-5 ${statusWash.destructive}`}
      data-testid="component-refused"
      role="status"
    >
      <p className="font-semibold text-destructive text-sm">
        Not shown: {title}
      </p>
      <p className="mt-0.5 text-foreground/80 text-xs">{reason}</p>
    </div>
  );
}
