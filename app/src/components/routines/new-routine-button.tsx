import { Link, useRouter } from "@tanstack/react-router";
import { IconPlus } from "@/components/icons";
import { Button } from "@/components/ui/button";

/**
 * New routine, opening the create screen. `agentId` starts it out for one Bot.
 *
 * Filled on a page's title row, as every list page's one add action is drawn (`PageShell`'s
 * `action`). `outline` where it stands alone in an empty state.
 */
export function NewRoutineButton({
  agentId,
  variant = "default",
}: {
  agentId?: string;
  variant?: "default" | "outline";
}) {
  // A list drawn with no router around it, as a skin's own tests draw it, has nowhere to link to.
  if (!useRouter({ warn: false })) return null;
  return (
    <Button
      render={(props) => (
        <Link
          {...props}
          search={agentId ? { agentId } : {}}
          to="/routines/new"
        />
      )}
      size="sm"
      variant={variant}
    >
      <IconPlus />
      New routine
    </Button>
  );
}
