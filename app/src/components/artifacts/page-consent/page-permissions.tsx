import {
  PAGE_CAPABILITIES,
  type PageCapability,
} from "@openbot/shared/artifacts/page-protocol";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import { PageRows } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { resetPagePermissionMutationOptions } from "@/lib/artifacts/page-permissions/mutations";
import {
  type PageCapabilityState,
  pagePermissionsQueryOptions,
} from "@/lib/artifacts/page-permissions/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import { CAPABILITY_WORDS } from "./page-consent-dialog";

/** What the person answered, in a few words. */
function answerWords(
  capability: PageCapability,
  state: PageCapabilityState,
): string {
  if (!state.available) return "Not available here.";
  if (state.decision === "allow")
    return capability === "apps" && state.botName
      ? `Allowed, with ${state.botName}'s apps.`
      : "Allowed.";
  if (state.decision === "deny") return "Not allowed.";
  return "Not asked yet.";
}

/**
 * Page permissions: what a page artifact may use for the person, and the way to change their mind.
 * Each capability says what they answered; Ask again forgets the answer, so the page asks the next
 * time it wants it. For the viewer's menu, beside the page.
 */
export function PagePermissions({ artifactId }: { artifactId: string }) {
  const permissions = useQuery(pagePermissionsQueryOptions(artifactId));
  const reset = useMutation(resetPagePermissionMutationOptions(queryClient));
  if (permissions.isPending) return null;
  if (permissions.error)
    return (
      <p className="text-destructive text-sm" role="alert">
        {loadFailure(
          permissions.error,
          "Couldn't load what this page may use. Try again in a moment.",
        )}
      </p>
    );
  return (
    <div className="flex flex-col gap-2">
      {reset.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(reset.error)}
        </p>
      ) : null}
      <PageRows className="mt-0">
        {PAGE_CAPABILITIES.map((capability, index) => {
          const words = CAPABILITY_WORDS[capability];
          const state = permissions.data[capability];
          const Icon = words.icon;
          return (
            <Fragment key={capability}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <Icon />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{words.name}</ItemTitle>
                  <ItemDescription>
                    {answerWords(capability, state)}
                  </ItemDescription>
                </ItemContent>
                {state.decision ? (
                  <ItemActions>
                    <Button
                      disabled={reset.isPending}
                      onClick={() => reset.mutate({ artifactId, capability })}
                      size="sm"
                      variant="outline"
                    >
                      Ask again
                    </Button>
                  </ItemActions>
                ) : null}
              </Item>
            </Fragment>
          );
        })}
      </PageRows>
    </div>
  );
}
