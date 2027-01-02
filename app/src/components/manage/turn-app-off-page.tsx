import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { removePluginServerMutationOptions } from "@/lib/apps/mutations";
import { appsQueryOptions } from "@/lib/apps/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useCurrentOrganizationInWords } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";

/**
 * THE NEW DESIGN'S TURN-OFF PAGE for "Offer {app}", where today's design asks in a dialog
 * (`TurnAppOffDialog`). Off is deleteApp, so the page says what that really does: everyone's
 * connection ends and every Bot loses its tools, and turning it back on brings neither back. The
 * design's own sentence says accounts stay connected, which this server doesn't do, so its words are
 * not used here. Turned off, it goes back to Connectors, where the app reads Off.
 */
export function TurnAppOffPage({ appId }: { appId: string }) {
  const navigate = useNavigate();
  const apps = useQuery(appsQueryOptions());
  const organization = useCurrentOrganizationInWords();
  const remove = useMutation(removePluginServerMutationOptions(queryClient));
  const app = apps.data?.find((one) => one.id === appId);
  const title = app?.title ?? appId;
  const back = { to: "/admin/plugins/$key", params: { key: appId } } as const;
  return (
    <PageShell
      backButton={{ label: title, linkProps: back }}
      title={`Turn off ${title}?`}
    >
      {apps.isPending ? null : apps.error ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(apps.error, "Couldn't load this connector. Try again.")}
        </p>
      ) : !app ? (
        <p className="text-muted-foreground text-sm" role="status">
          {title} is already off.
        </p>
      ) : (
        <>
          <p className="max-w-prose text-muted-foreground text-sm">
            Turning off {title} for everyone in{" "}
            {organization ?? "your organization"} ends everyone's connection to
            it, and every Bot loses its tools. Turning it back on doesn't bring
            those back: each person connects it again, and each Bot is given it
            again.
          </p>
          {remove.error ? (
            <p className="mt-4 text-destructive text-sm" role="alert">
              {failureSaid(remove.error)}
            </p>
          ) : null}
          <div className="mt-4 flex justify-end gap-3">
            <Button
              render={(props) => <Link {...props} {...back} />}
              size="sm"
              variant="ghost"
            >
              Keep it on
            </Button>
            <Button
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(appId, {
                  onSuccess: () =>
                    navigate({ to: "/admin/plugins", replace: true }),
                })
              }
              size="sm"
              variant="destructive"
            >
              {remove.isPending ? "Turning off…" : "Turn off"}
            </Button>
          </div>
        </>
      )}
    </PageShell>
  );
}
