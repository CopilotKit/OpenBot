import { ActivityCard } from "./activity-card";
import {
  ApprovalRulesApproval,
  ApprovalRulesCard,
} from "./approval-rules-card";
import { BoundariesApproval, BoundariesCard } from "./boundaries-card";
import {
  type GovernanceResult,
  governanceChangeOf,
  governanceResultOf,
} from "./governance-tool-results";
import type {
  SettingsApprovalBodies,
  SettingsToolCardProps,
  SettingsToolCards,
} from "./registry";
import { WhatIfCard } from "./what-if-card";

/**
 * The cards for the governance tools (settings MCP v2, slice 4): `manage_approval_rules`,
 * `manage_boundaries`, `check_what_if`, `search_activity`. One file per tool beside this one,
 * registered here by name.
 *
 * Each card reads the tool's structured output, which carries everything it draws, so it is the same
 * live and after a reload. A change's approval card leads with which way it moves protection, from
 * the preview's `protection`, in the same words as the card the change leaves behind.
 */

/** The output as this tool's card reads it, when it is this tool's. */
function resultFor<K extends GovernanceResult["kind"]>(
  props: SettingsToolCardProps,
  kind: K,
): Extract<GovernanceResult, { kind: K }> | undefined {
  const result = governanceResultOf(props.output);
  return result?.kind === kind
    ? (result as Extract<GovernanceResult, { kind: K }>)
    : undefined;
}

export const governanceSettingsToolCards: SettingsToolCards = {
  manage_approval_rules: (props) => (
    <ApprovalRulesCard
      asked={props.args}
      message={props.reason}
      result={resultFor(props, "approval_rules")}
      state={props.state}
    />
  ),
  manage_boundaries: (props) => (
    <BoundariesCard
      asked={props.args}
      message={props.reason}
      result={resultFor(props, "boundaries")}
      state={props.state}
    />
  ),
  check_what_if: (props) => (
    <WhatIfCard
      asked={props.args}
      message={props.reason}
      result={resultFor(props, "what_if")}
      state={props.state}
    />
  ),
  search_activity: (props) => (
    <ActivityCard
      asked={props.args}
      message={props.reason}
      result={resultFor(props, "activity")}
      state={props.state}
    />
  ),
};

/** Their own bodies for the approval card: which way protection moves, then the rows, before anything is saved. */
export const governanceSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_approval_rules: ({ change, args }) => {
    const view = governanceChangeOf(change);
    return view ? <ApprovalRulesApproval asked={args} change={view} /> : null;
  },
  manage_boundaries: ({ change, args }) => {
    const view = governanceChangeOf(change);
    return view ? <BoundariesApproval asked={args} change={view} /> : null;
  },
};
