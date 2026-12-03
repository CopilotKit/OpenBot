/**
 * Why an account deletion or a Slack or Teams link code was turned away, as a person reads it under
 * the row's Blocked. The row stores a reason code; the code is never shown.
 */
const TURNED_AWAY: Readonly<Record<string, Readonly<Record<string, string>>>> =
  {
    "account.deletion_refused": {
      only_owner: "They're the only owner of this organization.",
      owner_must_leave: "They have to leave this organization first.",
      only_admin: "They're the only admin of this organization.",
      windows_computer: "They still have a Windows computer here.",
    },
    "delivery.link_refused": {
      expired: "The code expired or was already used.",
      conversation_changed:
        "The conversation changed after the code was made.",
      not_allowed: "They aren't allowed to add Bots to Slack and Teams.",
      posted_in_shared:
        "The code was posted where others could see it, so it was cancelled.",
      already_linked: "That account is already linked to someone else.",
    },
  };

/** The sentence for one row's reason, or undefined for a row or a reason with none. */
export function turnedAwayLine(row: {
  eventType: string;
  payload?: Record<string, unknown>;
}): string | undefined {
  const reason = row.payload?.reason;
  if (typeof reason !== "string") return undefined;
  const reasons = TURNED_AWAY[row.eventType];
  return reasons && Object.hasOwn(reasons, reason) ? reasons[reason] : undefined;
}
