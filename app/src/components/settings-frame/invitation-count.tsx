import { useQuery } from "@tanstack/react-query";
import {
  receivedInvitationsQueryOptions,
  useJoinRequests,
} from "@/lib/organizations/queries";

/**
 * How many invitations to this person still wait for an answer, from the server's own list (an
 * expired, answered or withdrawn one is not waiting). Nothing while it loads, where it can't be
 * read, or where this OpenBot keeps one organization and so sends none.
 */
export function useWaitingInvitations(): number {
  const invitations = useQuery(receivedInvitationsQueryOptions()).data;
  return (
    invitations?.filter((invitation) => invitation.status === "pending")
      .length ?? 0
  );
}

/**
 * THE COUNT beside Organization, in Settings' navigation and in General's list on a phone, as the
 * design draws it: a quiet chip with the number of things there waiting for this person, gone once
 * there are none. Those are the invitations waiting for their answer and, for an owner or an admin,
 * the requests to join waiting for theirs (the design's "2 requests" on the way to a page's
 * requests). It reads as part of the row's name ("Organization, 1 invitation waiting, 2 requests to
 * join").
 */
export function InvitationCount() {
  const waiting = useWaitingInvitations();
  const asking = useJoinRequests().requests.length;
  const total = waiting + asking;
  if (total === 0) return null;
  const said = [
    waiting > 0
      ? `${waiting} ${waiting === 1 ? "invitation" : "invitations"} waiting`
      : null,
    asking > 0
      ? `${asking} ${asking === 1 ? "request" : "requests"} to join`
      : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <span
      aria-label={said}
      className="settings-count"
      data-slot="invitation-count"
      role="img"
    >
      {total}
    </span>
  );
}
