import { useMutation } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { IconCircleCheck } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { failureSaid } from "@/lib/load-failure";
import {
  ALREADY_ANSWERED,
  answeredSaid,
  JOIN_REQUESTS_HASH,
  REQUESTS_DESCRIPTION,
  REQUESTS_TITLE,
  requestedLine,
  requesterName,
  requestNoLongerWaits,
} from "@/lib/organizations/join-requests";
import {
  approveJoinRequestMutationOptions,
  declineJoinRequestMutationOptions,
} from "@/lib/organizations/mutations";
import { type JoinRequest, useJoinRequests } from "@/lib/organizations/queries";
import { addSeatAddress, seatRequired } from "@/lib/organizations/seat";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { PersonAvatar } from "./person-avatar";

/** What the section says after an answer: done, or somebody else got there first. */
type Said = { words: string; done: boolean };

/**
 * REQUESTS TO JOIN, on Organization settings, above Members and Invitations as the design puts a
 * page's requests above the rest ("Requests"). Only for an owner or an admin, and only while a
 * request waits (or an answer was just said). Each row is the person who asked (their picture, name
 * and address), when they asked, what they wrote, and Approve and Decline, as the design's request
 * page offers them. Answering takes the row off and says what happened at the top of the section, as
 * the design's "Approved the request…" does. Kept fresh while OpenBot is open (`useJoinRequests`).
 *
 * Approving in an organization that pays per member needs a free seat, as an invitation does: the
 * server's sentence, and for whoever can, Add a seat. A request somebody else answered meanwhile is
 * said in the design's words ("This request has already been reviewed.") and its row goes.
 *
 * As ChatGPT's workspaces list Pending requests on Members, Google Drive and Figma let the owner or
 * admin approve or decline, and the person hears either way.
 */
export function JoinRequestsSection() {
  const { organizationId, requests, admin } = useJoinRequests();
  const [said, setSaid] = useState<Said | null>(null);
  if (!admin || organizationId === undefined) return null;
  if (requests.length === 0 && !said) return null;
  return (
    <PageSection
      count={requests.length > 0 ? requests.length : undefined}
      description={requests.length > 0 ? REQUESTS_DESCRIPTION : undefined}
      id={JOIN_REQUESTS_HASH}
      title={REQUESTS_TITLE}
    >
      {said ? (
        <p
          className="join-request-notice"
          data-done={said.done ? "" : undefined}
          role="status"
        >
          {said.done ? <IconCircleCheck aria-hidden /> : null}
          {said.words}
        </p>
      ) : null}
      {requests.length > 0 ? (
        <PageRows>
          {requests.map((request, index) => (
            <Fragment key={request.id}>
              <JoinRequestRow
                onAnswered={setSaid}
                organizationId={organizationId}
                request={request}
              />
              {index !== requests.length - 1 && <Separator />}
            </Fragment>
          ))}
        </PageRows>
      ) : null}
    </PageSection>
  );
}

function JoinRequestRow({
  onAnswered,
  organizationId,
  request,
}: {
  onAnswered: (said: Said) => void;
  organizationId: string;
  request: JoinRequest;
}) {
  const approve = useMutation(approveJoinRequestMutationOptions(queryClient));
  const decline = useMutation(declineJoinRequestMutationOptions(queryClient));
  const name = requesterName(request);
  const message = request.message?.trim();
  const busy = approve.isPending || decline.isPending;
  const error = approve.error ?? decline.error;
  const seat = seatRequired(approve.error);
  const variables = { organizationId, joinRequestId: request.id };
  const answer = (which: "approved" | "declined") => {
    approve.reset();
    decline.reset();
    const mutation = which === "approved" ? approve : decline;
    mutation.mutate(variables, {
      onSuccess: () =>
        onAnswered({ words: answeredSaid(request, which), done: true }),
      onError: (thrown) => {
        if (requestNoLongerWaits(thrown))
          onAnswered({ words: ALREADY_ANSWERED, done: false });
      },
    });
  };
  return (
    <>
      <Item data-join-request={request.id} size="sm">
        <ItemMedia>
          <PersonAvatar person={request.person} />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="w-auto min-w-0">
            <span className="truncate">{name}</span>
          </ItemTitle>
          <ItemDescription className="line-clamp-1 break-all">
            {requestedLine(request)}
          </ItemDescription>
          {message ? (
            <ItemDescription
              className="line-clamp-none [overflow-wrap:anywhere]"
              data-slot="join-request-message"
            >
              “{message}”
            </ItemDescription>
          ) : null}
        </ItemContent>
        {/* The design's action bar: Approve filled, Decline outlined. Under the words on a phone. */}
        <ItemActions
          className="flex-wrap max-sm:basis-full"
          data-slot="join-request-actions"
        >
          {seat?.addSeatUrl ? (
            <a
              className={cn(buttonVariants({ size: "sm" }))}
              data-answer="add-seat"
              href={addSeatAddress(seat.addSeatUrl)}
            >
              Add a seat
            </a>
          ) : (
            <Button
              aria-label={`Approve ${name}`}
              data-answer="approve"
              disabled={busy}
              onClick={() => answer("approved")}
              size="sm"
            >
              {approve.isPending ? "Approving…" : "Approve"}
            </Button>
          )}
          <Button
            aria-label={`Decline ${name}`}
            data-answer="decline"
            disabled={busy}
            onClick={() => answer("declined")}
            size="sm"
            variant="outline"
          >
            {decline.isPending ? "Declining…" : "Decline"}
          </Button>
        </ItemActions>
      </Item>
      {error && !requestNoLongerWaits(error) ? (
        <p
          className={cn(
            "join-request-error text-pretty text-sm",
            // What a member costs is not a failure: the way on is beside it.
            seat ? "text-foreground" : "text-destructive",
          )}
          data-slot="join-request-error"
          role="alert"
        >
          {failureSaid(error)}
        </p>
      ) : null}
    </>
  );
}
