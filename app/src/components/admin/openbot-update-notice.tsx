import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  IconDownload,
  IconExternalLink,
  IconShieldExclamation,
} from "@/components/icons";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  asksForManagement,
  managementQueryOptions,
} from "@/lib/management/queries";
import {
  asksForOpenBotUpdate,
  type OpenBotUpdate,
  openbotUpdateQueryOptions,
  updateToShow,
} from "@/lib/openbot-update/queries";
import { cn } from "@/lib/utils";

/**
 * How to update a self-hosted OpenBot, with Helm or with Docker Compose (docs/deployment.md). The
 * docs of the repository OpenBot is published from, wherever the release itself came from.
 */
export const UPDATE_STEPS_URL =
  "https://github.com/CopilotKit/OpenBot/blob/main/docs/deployment.md#updating-openbot";

/**
 * The newer release, and how it gets installed, for an admin of an OpenBot a company runs itself.
 * Asked only where the server looks and only by an admin (`asksForOpenBotUpdate`); nothing for
 * anybody else, and nothing while loading, on a failed read, or where there is nothing newer.
 *
 * `managed`: CopilotKit's managed updates are connected with upgrades on, so the release is
 * installed in the maintenance window and nobody has to update it by hand. Read only where it is
 * said (`withManagement`), in Admin, where the page reads managed updates anyway; the Admin tab's
 * mark doesn't need it, so Settings asks nothing more.
 */
export function useOpenBotUpdate({
  withManagement,
}: {
  withManagement: boolean;
}): {
  update: OpenBotUpdate;
  managed: boolean;
} | null {
  const role = useQuery(currentUserQueryOptions()).data?.role;
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const asks = asksForOpenBotUpdate(capabilities.data, role);
  const update = useQuery({ ...openbotUpdateQueryOptions(), enabled: asks });
  const management = useQuery({
    ...managementQueryOptions(),
    enabled: withManagement && asks && asksForManagement(capabilities),
  });
  if (!asks || !updateToShow(update.data)) return null;
  const status = management.data?.applies ? management.data.status : undefined;
  return {
    update: update.data,
    managed: status?.state === "connected" && status.upgrades === "on",
  };
}

/**
 * At the top of Admin's overview and of Managed updates: a newer OpenBot is out, which release this
 * one runs and which is the newest, what's new in it, and how to update. Where CopilotKit's managed
 * updates install it, it says so and leads to Managed updates instead of the steps.
 *
 * A security problem in this release (`security`) is the warning tone and says updating fixes it.
 * Otherwise it is the quiet, neutral notice.
 *
 * Not dismissible, as Grafana's, Metabase's and Mattermost's aren't: it is quiet because it lives
 * only in Admin, and it goes when OpenBot is updated.
 */
export function OpenBotUpdateNotice({
  className,
  onManagementPage = false,
}: {
  className?: string;
  /** On Managed updates itself, which needs no link to itself. */
  onManagementPage?: boolean;
}) {
  const found = useOpenBotUpdate({ withManagement: true });
  if (!found) return null;
  const { update, managed } = found;
  const { current, latest, security, releaseNotesUrl } = update;
  // What this OpenBot runs, and, for a security problem, what fixes it.
  const runs = security
    ? `It runs ${current}, and ${latest ?? "the newest release"} fixes it.`
    : `This OpenBot runs ${current}.`;
  // Who installs it: the admin, or managed updates in the maintenance window.
  const how = managed
    ? "Managed updates install it in your next maintenance window."
    : "Update it with Helm or Docker Compose.";
  return (
    <Alert
      className={className}
      data-openbot-update={security ? "security" : "newer"}
      role={security ? "alert" : "status"}
      variant={security ? "warning" : "default"}
    >
      {security ? <IconShieldExclamation /> : <IconDownload />}
      <AlertTitle>
        {security
          ? "This OpenBot has a security problem"
          : `${latest ? `OpenBot ${latest}` : "A newer OpenBot"} is out`}
      </AlertTitle>
      <AlertDescription>
        {runs} {how}
      </AlertDescription>
      <div className="col-start-2 mt-2 flex flex-wrap gap-2">
        {managed ? (
          onManagementPage ? null : (
            <Link
              className={cn(buttonVariants({ size: "sm" }))}
              data-openbot-update-link="managed-updates"
              to="/admin/management"
            >
              Managed updates
            </Link>
          )
        ) : (
          <a
            className={cn(buttonVariants({ size: "sm" }))}
            data-openbot-update-link="update-steps"
            href={UPDATE_STEPS_URL}
            rel="noreferrer"
            target="_blank"
          >
            How to update
            <IconExternalLink data-icon="inline-end" />
          </a>
        )}
        {releaseNotesUrl ? (
          <a
            className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
            data-openbot-update-link="release-notes"
            href={releaseNotesUrl}
            rel="noreferrer"
            target="_blank"
          >
            What's new
            <IconExternalLink data-icon="inline-end" />
          </a>
        ) : null}
      </div>
    </Alert>
  );
}

/**
 * The small mark on the Admin entry, where an admin opens Admin, while a newer OpenBot is out:
 * the warning color for a security problem, the primary one otherwise. Read out once with the
 * entry's name. Nothing for anybody else.
 */
export function OpenBotUpdateDot() {
  const found = useOpenBotUpdate({ withManagement: false });
  if (!found) return null;
  const security = found.update.security;
  return (
    <>
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          security ? "bg-warning" : "bg-primary",
        )}
        data-openbot-update-dot={security ? "security" : "newer"}
      />
      <span className="sr-only">
        {security
          ? ", this OpenBot has a security problem"
          : ", a newer OpenBot is out"}
      </span>
    </>
  );
}
