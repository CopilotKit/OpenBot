import {
  IconHierarchy2,
  IconLogout,
  IconTrash,
  IconUserMinus,
  IconUserPlus,
  IconUsersGroup,
} from "@/components/icons";
import {
  type AdminCardState,
  AdminChangeCard,
  AdminChangeDetails,
} from "./admin-card-parts";
import type { ChangeView, TeamsResult } from "./admin-tool-results";

/**
 * `manage_teams`: a team made, renamed, moved or deleted, a person put in or taken out, or the person
 * asking leaving one, drawn as the Teams screens draw a team, with who the change reaches: the
 * team's people, since what a team is given is theirs. A team deleted names the people who lose
 * what it was given.
 *
 * SAID ONCE. That deleting a team can't be undone is the server's "who it reaches" sentence, the
 * words Slack and the phone show too. The card drew its own line under it as well, so the card said
 * it twice (found in the end-to-end check, 7 Dec 2026). A confirmation states it once, as GitHub's
 * Primer and Nielsen Norman Group advise.
 */

/** The mark on each changed row, for what was asked: the tool's own `action`. */
function rowIconOf(action: unknown) {
  if (action === "move") return IconHierarchy2;
  if (action === "add_member") return IconUserPlus;
  if (action === "remove_member") return IconUserMinus;
  if (action === "leave") return IconLogout;
  if (action === "delete") return IconTrash;
  return IconUsersGroup;
}

function captionOf(result: TeamsResult) {
  // A deleted team has nobody left in it to count.
  if (result.action === "delete")
    return `${result.organization} · ${result.team.name}`;
  const count = result.team.memberCount;
  return `${result.organization} · ${result.team.name} · ${count} ${count === 1 ? "person" : "people"}`;
}

export function ManageTeamsCard({
  result,
  asked,
  state,
  message,
}: {
  result?: TeamsResult;
  /** What the Bot asked for, which says what the card is about before there's a result. */
  asked?: { action?: unknown };
  state: AdminCardState;
  message?: string;
}) {
  return (
    <AdminChangeCard
      caption={result ? captionOf(result) : "Teams"}
      icon={IconUsersGroup}
      message={message}
      result={result}
      rowIcon={rowIconOf(result?.action ?? asked?.action)}
      state={state}
      title={result?.summary ?? "Manage teams"}
    />
  );
}

/** What the approval card shows while it waits. */
export function ManageTeamsApproval({
  change,
  asked,
}: {
  change: ChangeView;
  asked?: { action?: unknown };
}) {
  return (
    <AdminChangeDetails
      headline
      icon={rowIconOf(asked?.action)}
      result={change}
    />
  );
}
