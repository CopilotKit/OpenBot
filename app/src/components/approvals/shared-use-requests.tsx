import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Fragment } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { failureSaid } from "@/lib/load-failure";
import {
  approvalNamesTeam,
  decideSharedUseMutationKey,
  decideSharedUseMutationOptions,
  describeApproval,
  type SharedUseRequestReason,
  sharedUseRequestsQueryOptions,
} from "@/lib/plugins/shared-use";
import { teamListQueryOptions } from "@/lib/teams/queries";

const WHY: Record<SharedUseRequestReason, string> = {
  refused_call:
    "An action was blocked. This Bot reaches more people than approved.",
  publish: "Its owner widened who can reach it.",
  trigger: "Its owner added a trigger that lets outside messages steer it.",
  grant: "It was given the app's actions.",
};

/**
 * Requests to use a shared account, for an administrator to approve or decline: one row each,
 * saying what is approved now against what is asked, with the decision beneath. Nothing is drawn
 * for anyone else, or when nothing is waiting.
 */
export function SharedUseRequests() {
  const queryClient = useQueryClient();
  const me = useQuery(currentUserQueryOptions()).data;
  const isAdmin = isOrganizationAdmin(me?.role);
  const requests = useQuery(sharedUseRequestsQueryOptions(isAdmin));
  const decide = useMutation(decideSharedUseMutationOptions(queryClient));
  /*
   * Which requests have a decision out, and which: each row waits on its own alone, saying what it
   * is doing, and leaves the list only once the server has decided it (the factory's `onSuccess`).
   * Until then it is not approved, so nothing here says it is.
   */
  const pending = useMutationState({
    filters: { mutationKey: decideSharedUseMutationKey, status: "pending" },
    select: (write) =>
      write.state.variables as
        | { id: string; decision: "approve" | "decline" }
        | undefined,
  });
  const deciding = (id: string) =>
    pending.find((write) => write?.id === id)?.decision;
  /*
   * An approval keeps a team's id and a person reads its name, so the organization's teams are read
   * once for every row, and only when a row names one.
   */
  const teams = useQuery({
    ...teamListQueryOptions(),
    enabled:
      isAdmin &&
      (requests.data ?? []).some(
        (request) =>
          approvalNamesTeam(request.current) ||
          approvalNamesTeam(request.proposed),
      ),
  }).data?.teams;
  if (!isAdmin || !requests.data?.length) return null;

  return (
    <PageSection title="Shared account requests">
      {decide.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(decide.error)}
        </p>
      ) : null}
      <PageRows>
        {requests.data.map((request, index) => (
          <Fragment key={request.id}>
            {index > 0 ? <Separator /> : null}
            <Item size="sm">
              <ItemContent>
                <ItemTitle className="line-clamp-none">
                  {request.botName} wants the shared {request.title} account
                </ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {WHY[request.reason as SharedUseRequestReason] ??
                    request.reason}
                </ItemDescription>
                <p className="text-sm">
                  Now:{" "}
                  {request.current
                    ? describeApproval(request.current, teams)
                    : "Not approved"}
                </p>
                <p className="text-sm">
                  Asked: {describeApproval(request.proposed, teams)}
                </p>
              </ItemContent>
              <ItemFooter className="justify-start">
                <Button
                  disabled={deciding(request.id) !== undefined}
                  onClick={() =>
                    decide.mutate({ id: request.id, decision: "approve" })
                  }
                  size="sm"
                >
                  {deciding(request.id) === "approve"
                    ? "Approving…"
                    : "Approve"}
                </Button>
                <Button
                  disabled={deciding(request.id) !== undefined}
                  onClick={() =>
                    decide.mutate({ id: request.id, decision: "decline" })
                  }
                  size="sm"
                  variant="outline"
                >
                  {deciding(request.id) === "decline"
                    ? "Declining…"
                    : "Decline"}
                </Button>
              </ItemFooter>
            </Item>
          </Fragment>
        ))}
      </PageRows>
    </PageSection>
  );
}
