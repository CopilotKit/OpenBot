import { Link } from "@tanstack/react-router";
import { SHARED_TRANSCRIPT_COLUMN } from "@/components/shared-chat/columns";
import { Button } from "@/components/ui/button";
import { useRedesign } from "@/lib/deployment/queries";
import { cn } from "@/lib/utils";
import { transcriptColumn } from "./conversation-columns";

/**
 * ACCESS LOST, AS SLACK AND GOOGLE DOCS SAY IT: not an error in red but a plain statement that the
 * person no longer has the conversation, why that may be, and the one way back (someone in it adds
 * them again), with a way on to their own conversations.
 *
 * The server answers not found alike for a conversation the person was taken out of and one that was
 * deleted, so it never says which: "took you out of it, or it was deleted" covers both, and tells
 * somebody who was never in it nothing they didn't know.
 *
 * In the new design it sits where the empty conversation's start does, centred in the transcript's
 * column, in the conversation's words.
 */
export function AccessLost() {
  const redesign = useRedesign();
  return (
    <div
      className={cn(
        "flex flex-col gap-3",
        redesign
          ? cn("items-center py-[12dvh] text-center", SHARED_TRANSCRIPT_COLUMN)
          : cn("items-start py-8", transcriptColumn),
      )}
      data-slot="access-lost"
      role="status"
    >
      <p
        className={redesign ? "m-0 text-15 font-[560]" : "font-medium text-sm"}
      >
        You no longer have access to this conversation
      </p>
      <p
        className={
          redesign
            ? "m-0 max-w-[420px] text-14 text-muted-foreground"
            : "text-muted-foreground text-sm"
        }
      >
        Someone took you out of it, or it was deleted. To get back in, ask
        someone in it to add you again.
      </p>
      <Button render={<Link to="/" />} size="sm" variant="outline">
        Go to your conversations
      </Button>
    </div>
  );
}
