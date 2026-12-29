import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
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
 */
export function AccessLost() {
  return (
    <div
      className={cn("flex flex-col items-start gap-3 py-8", transcriptColumn)}
      data-slot="access-lost"
      role="status"
    >
      <p className="font-medium text-sm">
        You no longer have access to this conversation
      </p>
      <p className="text-muted-foreground text-sm">
        Someone took you out of it, or it was deleted. To get back in, ask
        someone in it to add you again.
      </p>
      <Button render={<Link to="/" />} size="sm" variant="outline">
        Go to your conversations
      </Button>
    </div>
  );
}
