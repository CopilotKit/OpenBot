import { useQuery } from "@tanstack/react-query";
import { receivedInvitationsQueryOptions } from "@/lib/organizations/queries";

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
 * design draws it: a quiet chip with the number of invitations waiting, gone once there are none.
 * It reads as part of the row's name ("Organization, 1 invitation waiting").
 */
export function InvitationCount() {
  const waiting = useWaitingInvitations();
  if (waiting === 0) return null;
  return (
    <span
      aria-label={`${waiting} ${waiting === 1 ? "invitation" : "invitations"} waiting`}
      className="settings-count"
      data-slot="invitation-count"
      role="img"
    >
      {waiting}
    </span>
  );
}
