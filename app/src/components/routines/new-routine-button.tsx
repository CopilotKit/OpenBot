import { IconPlus } from "@tabler/icons-react";
import { Link, useRouter } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";

/**
 * New routine, opening the create screen. `agentId` starts it out for one Bot.
 *
 * `outline` where it stands alone in an empty state, `ghost` on a page's title row, as Add
 * credential and New skill are drawn.
 */
export function NewRoutineButton({
  agentId,
  variant = "ghost",
}: {
  agentId?: string;
  variant?: "ghost" | "outline";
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
