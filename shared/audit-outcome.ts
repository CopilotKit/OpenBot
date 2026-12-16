import { isOpenBotActor } from "./openbot-actor";

/**
 * Whether a row in the trail is something this deployment turned away, something that was allowed
 * and then did not happen, or something that went through.
 *
 * THE TWO PLACES THAT DECIDE THIS HAVE TO BE ONE PLACE. The audit page asks the question twice: once
 * to colour and label a row, and once to build the `eventType` list behind the `Blocked` and
 * `Did not happen` saved views. They were two hand-written lists, and they had already drifted — a
 * refusal missing from the first is drawn as "Allowed", a refusal missing from the second is
 * missing from the view somebody clicks to ask what this deployment refused, and neither omission
 * says anything. So the lists live here, the page derives both from them, and a new refusal is added
 * in one place or in none.
 *
 * The server reads them too: its `outcome` filter on the audit list and export (`outcomeSql` in the
 * server's audit-filters.ts) is {@link outcomeOf} in SQL, so Activity's Outcome filter, its count and
 * Export CSV answer the same question over the whole trail.
 *
 * WHY "ALLOWED" IS THE ONE WRONG ANSWER. The page falls back to it for anything it does not
 * recognise, which is the right default for the many rows that are neither a refusal nor a failure —
 * a credential saved, a component published, a person's role changed. For a refusal it is not a
 * missing label, it is the opposite of what happened, on the screen an administrator opens to find
 * out what happened. A trail that is confidently wrong is worse than a silent one.
 */

/**
 * Refused: this deployment declined, and nothing was attempted.
 *
 * `mcp.callback_refused`, `routines.dispatch_refused` and `session.refused` are here even though no
 * policy judged anybody and, in the last two, no Bot was involved at all. Somebody filtering for
 * "what did this deployment turn away" wants them, and for each of the three this row is the only
 * evidence anywhere that anything was attempted: the wire answers all of them with the same opaque
 * refusal on purpose.
 */
export const REFUSED_EVENT_TYPES = [
  "computer.action_refused",
  "component.refused",
  "component.function_refused",
  "mcp.call_rejected",
  "mcp.callback_refused",
  "routines.dispatch_refused",
  /*
   * A hop one Bot was not allowed to make. The server calls this "the more important of
   * the pair": a hop that happened is visible in the transcript anyway, and a hop that was refused
   * is invisible everywhere else.
   */
  "agent.handoff_refused",
  /** An endpoint a stored agent tried to reach and the deployment would not dial. */
  "agent.dial_refused",
  /** A rotation aimed at a key the credential does not belong to, or at a revoked one. */
  "credential.rotation_refused",
  /** A revoked person still holding a bookmark, or an address outside the deployment. */
  "session.refused",
  /** A Bot asked for a computer of its own by somebody without "Isolated Bots", or that has no owner. */
  "bot.isolation_refused",
  /** A Bot that runs on somebody's own server, shared with everyone by a member, not an admin. */
  "bot.share_refused",
  /** A run that would have sent more tools than its model accepts, never sent to it. */
  "agent.tool_limit_refused",
  /**
   * A new computer refused because a limit on computers was reached: the organization's, the person's in it, or
   * OpenBot's own. Nothing was started.
   */
  "computer.limit_reached",
  /**
   * A run refused before it started because its model isn't allowed: by the organization's allowed
   * models, or the person's teams' (`rule` says which). It was drawn as "Allowed", and the Blocked
   * view, which asks for these types, never showed one.
   */
  "model.refused",
  /**
   * A file a Bot pulled from its computer and was not allowed to send: too large, empty, or a kind
   * OpenBot doesn't take. The download before it reads "Allowed", so this row says it never arrived.
   */
  "file.send_refused",
  /**
   * A Bot's task action refused before anything happened: one answer's cap on new tasks, a task
   * nobody could find, the person's words fitting another task, or a task already over.
   */
  "task.delegate_refused",
  "task.follow_up_refused",
  "task.stop_refused",
  /** A connection a Bot's computer refused by itself: a command's, or a page's. Reported by the computer. */
  "computer.network_refused",
  /** An account deletion an organization stopped: it needs the person, or holds a Windows computer of theirs. */
  "account.deletion_refused",
  /** A Slack or Teams link code that linked nobody: expired, posted where others saw it, or not allowed. */
  "delivery.link_refused",
] as const;

/**
 * Did not happen: nothing was refused, and nothing came of it either.
 *
 * Its own family because the difference is what somebody came to the row to find out. A boundary
 * holding and a Bot that was asked and never answered are different faults with different fixes, and
 * only one of them is the deployment working as configured.
 */
export const DID_NOT_HAPPEN_EVENT_TYPES = [
  "computer.action_failed",
  /** A person pressed Stop mid-action: the action did not happen, and nothing broke. */
  "computer.action_stopped",
  "agent.stream_stalled",
  /** A hop that was accepted, ran out of attempts, and never became the other Bot's turn. */
  "agent.handoff_failed",
  /** An action a person allowed that was then not carried out, or whose outcome is unknown. */
  "approval.not_carried_out",
  /** A question that reached nobody: the Bot stopped, and the person was never asked. */
  "agent.escalation_failed",
  /*
   * A tool call this deployment permitted and the vendor did not complete.
   *
   * The direct sibling of `computer.action_failed`, written by the same decide-record-then-act
   * order on the other acting surface: `callTool` writes the decision row first, attempts the
   * call, and then writes this instead of `mcp.call_succeeded` when the vendor answers `isError`
   * or the attempt throws. Every failure of a per-person connector lands here — no connection for
   * the asker, a refresh token the vendor stopped accepting, an API not enabled for the project —
   * which makes it the row somebody most often comes to this page to find, and it was the one row
   * of the family drawn in the same muted colour as a call that worked.
   */
  "mcp.call_failed",
  /*
   * A component's read that was granted and then broke.
   *
   * the server says this one is "deliberately not a refusal", and that is right: nothing
   * was forbidden. But it is not an allowance either. The row exists precisely because the read did
   * not happen, and the page already labels it "Could not be read" while colouring it as though it
   * had been.
   */
  "component.function_failed",
  /** A file the rules allowed that OpenBot couldn't keep, so the person never got it. */
  "file.send_failed",
  /** A subtask a Bot started that never finished: it broke, or the turn it was for was stopped. */
  "agent.subagent_failed",
  /** A computer had more to report than it could keep, so some of its record never reached the trail. */
  "computer.reports_dropped",
  /** A Windows VM whose computer is gone that the cloud would not delete: it is still there. */
  "computer.windows_left_behind",
  /** An export for a move that stopped before it was ready: nothing left this OpenBot. */
  "move.export_failed",
  /** An import that stopped partway. Applying it again goes on from where it stopped. */
  "move.import_failed",
] as const;

/** Every outcome a row can have: the values of the audit list's and export's `outcome` filter. */
export const AUDIT_OUTCOMES = ["allowed", "refused", "did-not-happen"] as const;

export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

const REFUSED = new Set<string>(REFUSED_EVENT_TYPES);
const DID_NOT_HAPPEN = new Set<string>(DID_NOT_HAPPEN_EVENT_TYPES);

type Row = { eventType: string; payload?: Record<string, unknown> };

/**
 * How a change came out, where its row says it did not simply happen: `failed` (it was tried and did
 * not happen) or `unknown` (it was started and nobody could confirm how it ended). Undefined for a
 * change that went through, whose row says nothing of it.
 */
export function changeOutcomeOf(
  payload: Record<string, unknown> | undefined,
): "failed" | "unknown" | undefined {
  return payload?.outcome === "failed" || payload?.outcome === "unknown"
    ? payload.outcome
    : undefined;
}

/**
 * What kind of thing this row is, for the label and the colour it is drawn in.
 *
 * Mostly its type. The two approval rows are the exception, because one type covers every answer:
 * `approval.person_decided` is a person allowing or denying, and `approval.evaluated` is the gate
 * allowing, asking or refusing. Read by type alone, a denial was drawn as "Allowed". They stay out of
 * the Blocked view, whose list is by type; the action a denial stopped is there as its own row.
 */
export function outcomeOf(row: string | Row): AuditOutcome {
  const { eventType, payload } =
    typeof row === "string" ? { eventType: row, payload: undefined } : row;
  if (REFUSED.has(eventType)) return "refused";
  if (DID_NOT_HAPPEN.has(eventType)) return "did-not-happen";
  // A folder action recorded before it was a computer's says how it went in its payload.
  if (
    eventType === "configuration.changed" &&
    payload?.change === "host_access_tool_call"
  ) {
    if (payload.outcome === "refused") return "refused";
    if (payload.outcome === "failed" || payload.outcome === "stopped")
      return "did-not-happen";
  }
  // A change to a person's memory says how it went in its payload: a Bot's ask refused, a read failed.
  if (eventType.startsWith("memory.")) {
    if (payload?.outcome === "refused") return "refused";
    if (payload?.outcome === "failed") return "did-not-happen";
  }
  /*
   * A change that failed, or one OpenBot started and could not confirm the end of, whatever its type:
   * a stop that did not stop, a reset that did not finish. Its row says so in `outcome`, and drawn
   * by type alone it read as done.
   */
  if (changeOutcomeOf(payload)) return "did-not-happen";
  if (eventType === "approval.person_decided" && payload?.decision === "deny")
    return "refused";
  if (
    eventType === "approval.evaluated" &&
    (payload?.outcome as { behaviour?: unknown } | undefined)?.behaviour ===
      "deny"
  )
    return "refused";
  return "allowed";
}

/** How a change can come out when it did not simply happen: what {@link changeOutcomeOf} reads. */
export const CHANGE_OUTCOMES = ["failed", "unknown"] as const;

/**
 * Every way a row can say it was started: the values of the audit list's and export's `startedBy`
 * filter, and of `initiatorKind`.
 */
export const STARTED_BY_KINDS = [
  "person",
  "deployment",
  "routine",
  "handoff",
  "memory",
  "responsibility",
  "directory",
  "unknown",
] as const;

/**
 * What started a row, as Activity's Started by says it. Two kinds of row are OpenBot's own change: a
 * configuration row that names OpenBot as its actor (`openbot:always-on`), and a component a build
 * brought, published on arrival (the only publish row with a `note`). Rows written before the server
 * recorded that say a person started them, and the trail cannot be rewritten, so they are read that
 * way here. A row the server says something other than a person started keeps what it says.
 *
 * The server's `startedBy` filter (`startedBySql` in its audit-filters.ts) is this in SQL.
 */
export function startedByKindOf(row: {
  eventType: string;
  initiatorKind?: string | null;
  payload?: Record<string, unknown>;
}): string {
  const kind = row.initiatorKind ?? "person";
  if (kind !== "person") return kind;
  const ownChange =
    (row.eventType === "configuration.changed" &&
      isOpenBotActor(row.payload?.actor)) ||
    (row.eventType === "component.published" &&
      typeof row.payload?.note === "string");
  return ownChange ? "deployment" : "person";
}
