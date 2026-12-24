import { useQuery } from "@tanstack/react-query";
import { statusFill } from "@/components/ui/status-tint";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { computerModeQueryOptions } from "@/lib/enterprise/queries";
import { cn } from "@/lib/utils";

/**
 * Said to an admin wherever Admin talks about computers: this OpenBot runs every person's Bots on
 * one computer, which is a proof-of-concept setup, and how to give each person their own.
 *
 * The server decides (the settings' `computerMode`): an OpenBot only one person uses answers
 * `per-person`, because that one computer is the person's own. Asked only where the settings exist:
 * by an admin, so nobody else asks for settings they can't read, and in the team edition, because
 * the personal edition (OpenBot Desktop) keeps no organization settings and answers them 404.
 * Nothing while loading, on a failed read, or from a server that does not say.
 */
export function SharedComputersNotice({ className }: { className?: string }) {
  const admin = isOrganizationAdmin(
    useQuery(currentUserQueryOptions()).data?.role,
  );
  const team =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "team";
  const mode = useQuery({
    ...computerModeQueryOptions(),
    enabled: admin && team,
  });
  if (!admin || !team || mode.data !== "shared") return null;
  return (
    <p
      className={cn(
        "rounded-md border border-warning/40 px-3 py-2 text-sm",
        statusFill.warning,
        className,
      )}
      data-shared-computers-notice=""
    >
      <span className="font-medium">Everyone's Bots share one computer.</span> A
      command one Bot runs can read another person's files there, so use this
      only for a proof of concept. To give each person a computer of their own,
      set <code>computers.mode: sandbox</code> in the Helm chart, or{" "}
      <code>COMPUTER_SUPERVISOR_URL</code> with Docker Compose.
    </p>
  );
}
