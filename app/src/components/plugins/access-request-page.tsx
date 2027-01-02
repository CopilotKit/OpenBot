import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { IconChevronRight } from "@/components/icons";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { RowMark } from "@/components/layout/row-mark";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  approveAppAccessRequestMutationOptions,
  dismissAppAccessRequestMutationOptions,
} from "@/lib/app-access/mutations";
import {
  type AppAccessRequest,
  appAccessInboxQueryOptions,
} from "@/lib/app-access/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useCurrentOrganizationInWords } from "@/lib/organizations/queries";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";
import { askedFor, requesterLabel } from "./access-requests";

/**
 * Connectors' Requests, as the new design lists them: one row per request, the app's mark, the app,
 * who asked and for which Bot, Urgent where they said so, each opening the request's own page.
 */
export function RequestRows({
  requests,
  marked,
}: {
  requests: readonly AppAccessRequest[];
  /** The request a notice about it opened (`?request=`): marked as the current one. */
  marked?: string;
}) {
  return (
    <PageSection title="Requests">
      <PageRows>
        {requests.map((request) => (
          <Item
            aria-current={request.id === marked ? "true" : undefined}
            data-request={request.id}
            key={request.id}
            render={
              <Link
                params={{ request: request.id }}
                to="/admin/plugins/requests/$request"
              />
            }
            size="sm"
          >
            <RowMark>
              <PluginLogo appId={request.appKey} name={request.appTitle} />
            </RowMark>
            <ItemContent>
              <ItemTitle>{request.appTitle}</ItemTitle>
              <ItemDescription>
                {[requesterLabel(request), request.botName]
                  .filter(Boolean)
                  .join(" · ")}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {request.urgent ? <Badge variant="warning">Urgent</Badge> : null}
              <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </ItemActions>
          </Item>
        ))}
      </PageRows>
    </PageSection>
  );
}

/**
 * ONE REQUEST'S OWN PAGE, where the new design answers it: what was asked and by whom, their reason
 * in their own words, what approving does, then Approve and Decline. Approving makes the connector
 * available to everyone in the organization; where Bot Admin is offered it also starts the Bot's
 * actions that change something at Ask first (the server's approve does it), and the page says so
 * before the press, as the approval card does.
 *
 * Answered, it goes back to Connectors. A request somebody answered meanwhile says so.
 */
export function AccessRequestPage({ requestId }: { requestId: string }) {
  const navigate = useNavigate();
  const inbox = useQuery(appAccessInboxQueryOptions(true));
  const organization = useCurrentOrganizationInWords();
  const asksFirst = useBotAdmin();
  const back = () => navigate({ to: "/admin/plugins", replace: true });
  const approve = useMutation(
    approveAppAccessRequestMutationOptions(queryClient),
  );
  const dismiss = useMutation(
    dismissAppAccessRequestMutationOptions(queryClient),
  );
  const request = inbox.data?.requests.find((one) => one.id === requestId);
  const busy = approve.isPending || dismiss.isPending;
  const error = approve.error ?? dismiss.error;
  return (
    <PageShell
      backButton={{ label: "Connectors", linkProps: { to: "/admin/plugins" } }}
      title={request ? askedFor(request) : "Request"}
    >
      {inbox.isPending ? null : inbox.error ? (
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            inbox.error,
            "Couldn't load this request. Try again in a moment.",
          )}
        </p>
      ) : !request ? (
        <p className="text-muted-foreground text-sm" role="status">
          This request has already been reviewed.
        </p>
      ) : (
        <>
          <PageRows>
            <Item size="sm">
              <RowMark>
                <PluginLogo appId={request.appKey} name={request.appTitle} />
              </RowMark>
              <ItemContent>
                <ItemTitle>{request.appTitle}</ItemTitle>
                <ItemDescription>
                  {requesterLabel(request)} asked{" "}
                  {relativeTime(request.createdAt)}
                </ItemDescription>
              </ItemContent>
              {request.urgent ? (
                <ItemActions>
                  <Badge variant="warning">Urgent</Badge>
                </ItemActions>
              ) : null}
            </Item>
          </PageRows>
          <div className="mt-4 flex flex-col gap-3 text-muted-foreground text-sm">
            {request.note ? (
              <p className="break-words text-foreground">
                “{request.note.trim()}”
              </p>
            ) : null}
            {request.kind === "connect_shared" ? (
              <p>
                Approval confirms the shared {request.appTitle} account is
                connected.
              </p>
            ) : (
              <p>
                Approval makes this connector available to everyone in{" "}
                {organization ?? "your organization"}.
              </p>
            )}
            {request.agentId && request.kind !== "connect_shared" ? (
              <p data-starts-at={asksFirst ? "ask" : undefined}>
                {asksFirst
                  ? `${request.botName ?? "The Bot"} will ask before making changes. `
                  : null}
                Everyone still connects their own account.
              </p>
            ) : null}
          </div>
          {error ? (
            <p className="mt-4 text-destructive text-sm" role="alert">
              {failureSaid(error)}
            </p>
          ) : null}
          <div className="mt-4 flex justify-end gap-3">
            <Button
              disabled={busy}
              onClick={() => {
                approve.reset();
                dismiss.mutate(request.id, { onSuccess: back });
              }}
              size="sm"
              variant="outline"
            >
              {dismiss.isPending ? "Declining…" : "Decline"}
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                dismiss.reset();
                approve.mutate({ id: request.id }, { onSuccess: back });
              }}
              size="sm"
            >
              {approve.isPending ? "Approving…" : "Approve"}
            </Button>
          </div>
        </>
      )}
    </PageShell>
  );
}
