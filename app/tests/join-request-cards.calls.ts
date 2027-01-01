import { ranResult } from "./settings-tool-cards-admin.calls";

/**
 * The calls for requests to join an organization that join-request-cards.fixture.tsx draws in a
 * conversation, with what the server answers for each (the shapes in the request-access contract):
 * `manage_people`'s `list_join_requests`, `approve_join_request` and `decline_join_request`, and
 * `manage_my_membership`'s `request_to_join`. Each is waiting on the person (an approval request
 * whose target carries the tool's preview), ran (the tool's output as the server writes it for the
 * model), or was refused.
 *
 * Shared by the page and the tests that serve its approvals, so they say the same thing.
 */

export type JoinCall = {
  id: string;
  scene: "admin" | "member";
  ask: string;
  tool: "manage_people" | "manage_my_membership";
  args: Record<string, unknown>;
  /** The preview while it waits. */
  change?: Record<string, unknown>;
  state: "waiting" | "done" | "refused";
  /** What the transcript holds as the call's result, if it has one yet. */
  result?: string;
};

/** The organization the member's link names: never drawn on the member's side. */
export const LINKED = "org_elsewhere";

export const SAM = {
  id: "sam",
  email: "sam.ortiz@northwind.example",
  name: "Sam Ortiz",
  image: null,
};
export const ANA = {
  id: "ana",
  email: "ana.lima@northwind.example",
  name: null,
  image: null,
};

const SAM_REQUEST = {
  id: "jr_sam",
  person: SAM,
  message: "I run the Tuesday ops review and need the routines.",
  requestedAt: "2026-12-31T09:00:00.000Z",
};
const ANA_REQUEST = {
  id: "jr_ana",
  person: ANA,
  message: null,
  requestedAt: "2026-12-30T09:00:00.000Z",
};

const APPROVE = {
  before: { status: "waiting", person: SAM },
  after: { status: "member", person: SAM },
  summary: "Let Sam Ortiz in as a member",
};
const DECLINE = {
  before: { status: "waiting", person: ANA },
  after: { status: "declined", person: ANA },
  summary: `Turn down ${ANA.email}'s request to join`,
};
/** The preview of a member's ask, as a server might send it: it names the link's organization. */
const ASK = {
  before: { organizationId: LINKED, requested: false },
  after: { organizationId: LINKED, requested: true },
  summary: "Ask to join an organization",
};

export const MESSAGE = "I'm on the Tuesday ops review.";

export const JOIN_CALLS: JoinCall[] = [
  {
    id: "call-list",
    scene: "admin",
    ask: "Has anyone asked to join?",
    tool: "manage_people",
    args: { action: "list_join_requests" },
    state: "done",
    result: ranResult({ joinRequests: [SAM_REQUEST, ANA_REQUEST] }),
  },
  {
    id: "call-approve-waiting",
    scene: "admin",
    ask: "Let Sam in.",
    tool: "manage_people",
    args: { action: "approve_join_request", joinRequestId: SAM_REQUEST.id },
    change: APPROVE,
    state: "waiting",
  },
  {
    id: "call-approve-done",
    scene: "admin",
    ask: "Allowed.",
    tool: "manage_people",
    args: { action: "approve_join_request", joinRequestId: SAM_REQUEST.id },
    state: "done",
    result: ranResult({
      member: {
        ...SAM,
        role: "member",
        joinedAt: "2026-12-31T10:00:00.000Z",
        removable: true,
        assignableRoles: [],
      },
      change: APPROVE,
    }),
  },
  {
    id: "call-decline-done",
    scene: "admin",
    ask: "Turn down the other one.",
    tool: "manage_people",
    args: { action: "decline_join_request", joinRequestId: ANA_REQUEST.id },
    state: "done",
    result: ranResult({ declined: true, person: ANA, change: DECLINE }),
  },
  {
    id: "call-decline-refused",
    scene: "admin",
    ask: "Turn down Lee's request.",
    tool: "manage_people",
    args: { action: "decline_join_request", joinRequestId: "jr_lee" },
    state: "refused",
    result: "Refused. This request was already answered.",
  },
  {
    id: "call-ask-waiting",
    scene: "member",
    ask: `Ask to join the organization at https://openbot.example/?organization=${LINKED}`,
    tool: "manage_my_membership",
    args: {
      action: "request_to_join",
      organizationId: LINKED,
      message: MESSAGE,
    },
    change: ASK,
    state: "waiting",
  },
  {
    id: "call-ask-done",
    scene: "member",
    ask: "Yes, send it.",
    tool: "manage_my_membership",
    args: {
      action: "request_to_join",
      organizationId: LINKED,
      message: MESSAGE,
    },
    state: "done",
    result: ranResult({ requested: true }),
  },
];

/** The approval requests the waiting calls opened, as the approvals API lists them. */
export function waitingJoinRequests(): unknown[] {
  return JOIN_CALLS.filter((call) => call.state === "waiting").map((call) => ({
    id: `approval-${call.id}`,
    status: "pending",
    createdAt: "2026-12-31T10:00:00.000Z",
    action: {
      botId: "ops-bot",
      toolRef: `openbot-settings/${call.tool}`,
      effect: "write",
      scope: "openbot-settings",
      threadId: `thread-${call.scene}`,
      toolCallId: call.id,
      args: call.args,
      target: { change: call.change },
      policy: {
        behaviour: "ask",
        source: "safety",
        reason:
          call.tool === "manage_people"
            ? "Letting someone into your organization always asks you first."
            : "Asking to join an organization asks you first.",
        closed: true,
      },
    },
  }));
}
