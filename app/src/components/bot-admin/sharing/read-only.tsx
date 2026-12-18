import { IconEye } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { READ_ONLY_LINE, READ_ONLY_TAG } from "./words";

/**
 * In place of the message box, for someone who may read a shared conversation but not post in it
 * (Read, from its Bot's sharing): one plain line in the box's own frame, where the box would be, as
 * Slack says a channel is read only for anyone without permission to post. They still read along
 * live and show among who's here.
 */
export function ReadOnlyComposerLine({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "flex items-center gap-2.5 rounded-xl border border-border border-t-border-lit bg-muted px-4 py-3.5 text-muted-foreground text-sm",
        className,
      )}
      data-slot="read-only-composer"
      role="note"
    >
      <IconEye aria-hidden="true" className="size-4 shrink-0" />
      <span>{READ_ONLY_LINE}</span>
    </div>
  );
}

/** The tag on a member who may only read, in a conversation's people list. */
export function ReadOnlyTag() {
  return (
    <Badge data-slot="read-only-tag" variant="muted">
      {READ_ONLY_TAG}
    </Badge>
  );
}
