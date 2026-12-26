import { useQuery } from "@tanstack/react-query";
import { PageSection } from "@/components/layout/page-shell";
import { botAdminAppRequestsQueryOptions } from "@/lib/bot-app-requests/queries";
import { ClientError } from "@/lib/client";
import { botAdminQueryOptions } from "@/lib/deployment/queries";
import { loadFailure } from "@/lib/load-failure";
import {
  REQUESTS_DESCRIPTION,
  RequestRows,
  WaitingCount,
} from "./app-requests";

/**
 * Bot admin's home: every app request across the Bots the reader looks after, the same rows as a
 * Bot's Connectors tab, each with its Bot's orb and name opening that Bot's Connectors tab.
 *
 * Self-contained, for Bot admin's landing to mount. Only where the server offers Bot admin
 * (`botAdminQueryOptions`, exactly true); a 403 (Bot admin off, or nobody's Bots to review) draws
 * nothing.
 */
export function BotAdminAppRequests() {
  const offered = useQuery(botAdminQueryOptions());
  const inbox = useQuery(
    botAdminAppRequestsQueryOptions(offered.data === true),
  );
  if (offered.data !== true || inbox.isPending) return null;
  if (inbox.error) {
    if (inbox.error instanceof ClientError && inbox.error.status === 403)
      return null;
    return (
      <PageSection title="Connector requests">
        <p className="mt-2 text-destructive text-sm" role="alert">
          {loadFailure(inbox.error, "Couldn't load connector requests.")}
        </p>
      </PageSection>
    );
  }
  return (
    <PageSection
      action={<WaitingCount count={inbox.data.waitingTotal} />}
      description={REQUESTS_DESCRIPTION}
      id="requests"
      title="Connector requests"
    >
      <RequestRows inbox={inbox.data} withBot />
    </PageSection>
  );
}
