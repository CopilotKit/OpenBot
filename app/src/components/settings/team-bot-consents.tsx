import { useMutation, useQuery } from "@tanstack/react-query";
import { IconApps } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import { clearTeamBotConsentsMutationOptions } from "@/lib/team-bots";
import { queryClient } from "@/query-client";

/**
 * A Bot someone shared with you uses your own account at an app, never its owner's, and only once
 * you allowed it: with Allow on the app's row on the Bot's page, or on the card it shows you in a
 * conversation. This forgets every one of those answers, so each such Bot asks again.
 *
 * On Approvals rather than Connections because it is an answer to "may this Bot use my apps",
 * which is the question every other row on Approvals answers, not a connection of its own.
 */
export function TeamBotConsents() {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const clear = useMutation(clearTeamBotConsentsMutationOptions(queryClient));
  if (personal) return null;
  return (
    <PageSection
      description="A Bot shared with you uses your own accounts, and asks you first. Allow it on the Bot's page, or when it asks in a conversation."
      title="Shared Bots"
    >
      {clear.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(clear.error)}
        </p>
      ) : null}
      <PageRows>
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconApps />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>Apps you let shared Bots use</ItemTitle>
            <ItemDescription>
              {clear.isSuccess
                ? "Reset. Each shared Bot will ask again."
                : "Forget every answer, so each shared Bot asks again."}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button
              disabled={clear.isPending}
              onClick={() => clear.mutate()}
              size="sm"
              variant="outline"
            >
              Reset
            </Button>
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}
