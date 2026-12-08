import { Link, useRouterState } from "@tanstack/react-router";
import { IconBug } from "@/components/icons";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useOffersBugReports } from "@/lib/deployment/queries";

/**
 * Report a bug, in Help: opens the screen of its own, carrying the page the person was on (its path
 * alone, never its query), so the report can say where it happened. Not there where whoever runs
 * this OpenBot switched bug reporting off.
 */
export function ReportBugMenuItem({ className }: { className?: string }) {
  const path = useRouterState({ select: (state) => state.location.pathname });
  const offered = useOffersBugReports();
  if (!offered) return null;
  const from = path === "/report-a-bug" ? undefined : path;
  return (
    <DropdownMenuItem
      className={className}
      render={<Link search={from ? { from } : {}} to="/report-a-bug" />}
    >
      <IconBug />
      Report a bug
    </DropdownMenuItem>
  );
}
