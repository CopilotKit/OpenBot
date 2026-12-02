import { Link, useRouter } from "@tanstack/react-router";
import { IconPlus } from "@/components/icons";
import { PageAddButton } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";

/**
 * New routine, opening the create screen. `agentId` starts it out for one Bot.
 *
 * The page's one add action on a page's title row (`PageAddButton`), `outline` where it stands
 * alone in an empty state.
 */
export function NewRoutineButton({
  agentId,
  variant = "page",
}: {
  agentId?: string;
  /** `page` for `PageShell`'s `action`, `outline` for an empty state. */
  variant?: "page" | "outline";
}) {
  // A list drawn with no router around it, as a skin's own tests draw it, has nowhere to link to.
  if (!useRouter({ warn: false })) return null;
  if (variant === "page")
    return (
      <PageAddButton
        link={{ search: agentId ? { agentId } : {}, to: "/routines/new" }}
      >
        New routine
      </PageAddButton>
    );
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
      variant="outline"
    >
      <IconPlus />
      New routine
    </Button>
  );
}
