/**
 * Whether a row in the trail was turned away, allowed and then did not happen, or went through, and
 * the saved views built from the same lists.
 *
 * The lists and the rule live in `@openbot/shared/audit-outcome`, which the server reads too: its
 * `outcome` filter is the same rule in SQL, so Activity's Outcome filter and Export CSV agree. See
 * that file for why there is one place that decides.
 */
import {
  CHANGE_OUTCOMES,
  DID_NOT_HAPPEN_EVENT_TYPES,
} from "@openbot/shared/audit-outcome";

export {
  AUDIT_OUTCOMES,
  type AuditOutcome,
  CHANGE_OUTCOMES,
  changeOutcomeOf,
  DID_NOT_HAPPEN_EVENT_TYPES,
  outcomeOf,
  REFUSED_EVENT_TYPES,
  STARTED_BY_KINDS,
  startedByKindOf,
} from "@openbot/shared/audit-outcome";

/**
 * Every row about one action a Bot took on its computer, whatever became of it.
 *
 * The Computer actions view used to ask for `computer.action_allowed` alone, so a refused, failed or
 * stopped action was missing from the one view named for them, and the actions that remained all
 * read as allowed.
 */
export const COMPUTER_ACTION_EVENT_TYPES = [
  "computer.action_allowed",
  "computer.action_refused",
  "computer.action_failed",
  "computer.action_stopped",
] as const;

/**
 * OpenBot's own working, which the personal edition's Activity leaves out, and the rule that draws an
 * action once. Shared with the server, whose Activity report counts what this page shows.
 */
export {
  CALLS_RECORDED_AS_CHANGES,
  OPENBOT_WORKING_EVENT_TYPES,
  oneRowPerAction,
} from "@openbot/shared/activity-rows";

/**
 * The Did not happen view's query: its types, and every change that failed or whose end nobody could confirm,
 * whatever its type (a stop that did not stop keeps `computer.stopped`). The server matches either.
 */
export function didNotHappenFilter(): `?eventType=${string}&changeOutcome=${string}` {
  return `${eventTypeFilter(DID_NOT_HAPPEN_EVENT_TYPES)}&changeOutcome=${CHANGE_OUTCOMES.join(",")}`;
}

/** The `eventType` query one of the saved views filters by. */
export function eventTypeFilter(
  types: readonly string[],
): `?eventType=${string}` {
  return `?eventType=${types.join(",")}`;
}
