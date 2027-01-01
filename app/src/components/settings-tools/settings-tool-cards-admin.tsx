import type { AdminCardState } from "./admin-card-parts";
import { adminResultOf, changeViewOf } from "./admin-tool-results";
import {
  AnswerJoinRequestCard,
  JoinRequestApproval,
  ListJoinRequestsCard,
} from "./join-request-cards";
import { ManagePeopleApproval, ManagePeopleCard } from "./manage-people-card";
import { ManageTeamsApproval, ManageTeamsCard } from "./manage-teams-card";
import type {
  SettingsApprovalBodies,
  SettingsToolCardProps,
  SettingsToolCards,
} from "./registry";
import {
  UpdateOrganizationSettingsApproval,
  UpdateOrganizationSettingsCard,
} from "./update-organization-settings-card";

/**
 * The cards for an admin's changes to the organization: `update_organization_settings`,
 * `manage_people`, `manage_teams`. One file per tool beside this one, registered here by name.
 *
 * A card reads the tool's structured output, which carries everything it draws (what changed, who
 * it reaches, the screens it shows on), so it is the same live and after a reload.
 */

/** The output as this tool's card reads it, when it is this tool's. */
function resultFor<K extends "organization_settings" | "people" | "teams">(
  props: SettingsToolCardProps,
  kind: K,
) {
  const result = adminResultOf(props.output);
  return result?.kind === kind
    ? (result as Extract<NonNullable<typeof result>, { kind: K }>)
    : undefined;
}

const stateOf = (props: SettingsToolCardProps): AdminCardState => props.state;

const JOIN_ACTIONS = [
  "list_join_requests",
  "approve_join_request",
  "decline_join_request",
] as const;
type JoinAction = (typeof JOIN_ACTIONS)[number];

/**
 * Which of `manage_people`'s requests-to-join actions a call is, from what the Bot asked or, where
 * the call's arguments didn't come through, from the shape of the answer. Null for every other action.
 */
function joinActionOf(
  args: Record<string, unknown>,
  output: Record<string, unknown> | null,
): JoinAction | null {
  const asked = (JOIN_ACTIONS as readonly unknown[]).includes(args.action)
    ? (args.action as JoinAction)
    : null;
  if (asked) return asked;
  if (args.action !== undefined || !output) return null;
  if (Array.isArray(output.joinRequests)) return "list_join_requests";
  if (output.declined === true) return "decline_join_request";
  const change = output.change as { after?: { status?: unknown } } | undefined;
  return change?.after?.status === "member" ? "approve_join_request" : null;
}

export const adminSettingsToolCards: SettingsToolCards = {
  update_organization_settings: (props) => (
    <UpdateOrganizationSettingsCard
      message={props.reason}
      result={resultFor(props, "organization_settings")}
      state={stateOf(props)}
    />
  ),
  manage_people: (props) => {
    // Requests to join answer in their own shape, with no `kind`: drawn by their own cards.
    const join = joinActionOf(props.args, props.output);
    if (join === "list_join_requests")
      return (
        <ListJoinRequestsCard
          output={props.output}
          state={stateOf(props)}
          {...(props.reason ? { reason: props.reason } : {})}
        />
      );
    if (join)
      return (
        <AnswerJoinRequestCard
          answer={join === "approve_join_request" ? "approved" : "declined"}
          output={props.output}
          state={stateOf(props)}
          {...(props.reason ? { reason: props.reason } : {})}
        />
      );
    return (
      <ManagePeopleCard
        asked={props.args}
        message={props.reason}
        result={resultFor(props, "people")}
        state={stateOf(props)}
      />
    );
  },
  manage_teams: (props) => (
    <ManageTeamsCard
      asked={props.args}
      message={props.reason}
      result={resultFor(props, "teams")}
      state={stateOf(props)}
    />
  ),
};

/** Their own bodies for the approval card: the same rows the card draws, before anything is saved. */
export const adminSettingsApprovalBodies: SettingsApprovalBodies = {
  update_organization_settings: ({ change }) => {
    const view = changeViewOf(change);
    return view ? <UpdateOrganizationSettingsApproval change={view} /> : null;
  },
  manage_people: ({ change, args }) => {
    const join = joinActionOf(args, null);
    if (join === "approve_join_request" || join === "decline_join_request")
      return <JoinRequestApproval change={change} tool={join} />;
    const view = changeViewOf(change);
    return view ? <ManagePeopleApproval asked={args} change={view} /> : null;
  },
  manage_teams: ({ change, args }) => {
    const view = changeViewOf(change);
    return view ? <ManageTeamsApproval asked={args} change={view} /> : null;
  },
};
