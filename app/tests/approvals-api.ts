/**
 * The approvals API as the server answers it, for a test that fakes `fetch` by hand.
 *
 * The app reads what waits on a person (approvals and questions), what they set for themselves
 * (preferences, their own rules, what they allowed for one conversation) and what the organization
 * set for everybody (its approval settings and rules) through the client generated from
 * api/openapi.yaml, at `/api/v2/organizations/default/...`, and draws them as one inbox. A test
 * written against that one inbox passes it here and gets each of the API's answers.
 */

import type { ZodType } from "zod";
import * as ruleContract from "../src/lib/api/generated/approval-rules/approval-rules.zod";
import * as contract from "../src/lib/api/generated/approvals/approvals.zod";

/**
 * The Response a real `fetch` returns. Read before any test registers happy-dom, as each test file
 * that needs it does at its top.
 */
const NativeResponse = globalThis.Response;

const ORGANIZATION = "/api/v2/organizations/default";
const ME = `${ORGANIZATION}/people/me`;
export const APPROVALS_PATH = `${ME}/approvals`;
export const QUESTIONS_PATH = `${ME}/questions`;
export const APPROVAL_PREFERENCES_PATH = `${ME}/approval-preferences`;
export const PERSON_APPROVAL_RULES_PATH = `${ME}/approval-rules`;
export const CONVERSATION_GRANTS_PATH = `${ME}/conversation-grants`;
export const COMPUTER_STEPS_PATH = `${ME}/computer-steps`;
export const APPROVAL_SETTINGS_PATH = `${ORGANIZATION}/approval-settings`;
export const APPROVAL_RULES_PATH = `${ORGANIZATION}/approval-rules`;

const segment = (id: string) => encodeURIComponent(id);
/** Where one approval is decided. */
export const approvalDecisionPath = (id: string) =>
  `${APPROVALS_PATH}/${segment(id)}/decide`;
/** Where one question is answered, and where it is put down unanswered. */
export const questionResponsePath = (id: string) =>
  `${QUESTIONS_PATH}/${segment(id)}/respond`;
export const questionDismissalPath = (id: string) =>
  `${QUESTIONS_PATH}/${segment(id)}/dismiss`;
/** One rule of the person's own, and one of the organization's. */
export const personApprovalRulePath = (id: string) =>
  `${PERSON_APPROVAL_RULES_PATH}/${segment(id)}`;
export const approvalRulePath = (id: string) =>
  `${APPROVAL_RULES_PATH}/${segment(id)}`;
/** One "Allow for this conversation". */
export const conversationGrantPath = (id: string) =>
  `${CONVERSATION_GRANTS_PATH}/${segment(id)}`;
/** How one conversation asks, by its thread. */
export const approvalModePath = (threadId: string) =>
  `${ME}/approval-modes/${segment(threadId)}`;

/** Whether one Bot skips approvals in the person's own conversations with it. */
export const botApprovalModePath = (botId: string) =>
  `${ME}/bot-approval-modes/${segment(botId)}`;

/**
 * Skip approvals as the server keeps it, for a test that turns it on and off: the organization's
 * switch, the person's choice for each Bot, and for each conversation, which wins over its Bot's.
 */
export class SkipApprovalsServer {
  /** The organization's switch. Undefined is a server without Skip approvals. */
  available: boolean | undefined = true;
  /** Whether an admin chose it; false is a team's own start, off. */
  chosen = true;
  /** The Bots somebody else owns, which have no setting. */
  others = new Set<string>();
  bots = new Map<string, boolean>();
  conversations = new Map<string, boolean>();
  /** Every change asked for, in order. */
  written: { path: string; skipApprovals: unknown }[] = [];
  /** The next change is refused with this sentence, when set. */
  refuse: string | null = null;

  constructor(
    /** The Bot each conversation is with, by its thread. */
    private readonly botOf: (threadId: string) => string | undefined,
  ) {}

  /** What the organization's approval settings say about it. */
  team() {
    return this.available === undefined
      ? {}
      : {
          skipApprovalsAvailable: this.available,
          skipApprovalsAvailableSet: this.chosen,
        };
  }

  private conversation(threadId: string) {
    const own = this.conversations.get(threadId);
    const bot = this.bots.get(this.botOf(threadId) ?? "") === true;
    const on = this.available === true && (own ?? bot);
    return {
      asksEveryStep: false,
      ...(this.available === undefined
        ? {}
        : {
            skipApprovals: {
              on,
              setBy: on ? (own === undefined ? "bot" : "conversation") : null,
              available: this.available,
              unavailableReason: this.available ? null : "organization",
            },
          }),
    };
  }

  /** The answer to a read or a change of either, or undefined when the request is neither. */
  answer(method: string, input: unknown, sent?: string | null) {
    const path = pathOf(input);
    const [, kind, encoded] =
      /\/people\/me\/(approval-modes|bot-approval-modes)\/([^/]+)$/.exec(
        path,
      ) ?? [];
    if (!kind || encoded === undefined) return undefined;
    const id = decodeURIComponent(encoded);
    const ofBot = kind === "bot-approval-modes";
    // A server without it has no such routes, but for the conversation's read, which is older.
    if (this.available === undefined && (ofBot || method !== "GET"))
      return problemResponse(404, "Not found.");
    if (method === "PATCH") {
      const { skipApprovals } = JSON.parse(sent ?? "{}");
      this.written.push({ path, skipApprovals });
      if (this.refuse) return problemResponse(400, this.refuse);
      const kept = ofBot ? this.bots : this.conversations;
      if (skipApprovals === null) kept.delete(id);
      else kept.set(id, skipApprovals === true);
    }
    return ofBot
      ? served(contract.GetBotApprovalModeResponse, {
          skipApprovals: this.bots.get(id) === true && !this.others.has(id),
          available: this.available === true && !this.others.has(id),
          unavailableReason: this.others.has(id)
            ? "not_owner"
            : this.available
              ? null
              : "organization",
        })
      : served(contract.GetApprovalModeResponse, this.conversation(id));
  }
}

/** The inbox a test describes: the screens' one object, any part of which it may leave out. */
export type TestInbox = {
  enabled?: boolean;
  requests?: readonly unknown[];
  rules?: readonly unknown[];
  teamRules?: readonly unknown[];
  conversationGrants?: readonly unknown[];
  preferences?: {
    enabled?: boolean;
    autoReview?: boolean;
    hostCommands?: string;
    /**
     * The mode the person chose, null to follow the organization's. Given (null included), the
     * server answers as one with approval modes: `mode` and `effectiveMode`, and the
     * organization's `defaultMode`, `defaultModeSet` and `autoModeAvailable`. Left out, as one
     * from before them.
     */
    mode?: "manual" | "auto" | null;
  };
  team?: {
    /** The organization's default mode; null or missing is OpenBot's own (manual). */
    defaultMode?: "manual" | "auto" | null;
    autoModeAvailable?: boolean;
    [key: string]: unknown;
  };
  hostCommands?: string;
  questions?: readonly unknown[];
  /** The app actions the person set, as the server keeps them. Only on a server with modes. */
  toolPermissions?: readonly { toolRef: string; level: string }[];
  /**
   * The app actions an admin set for everybody (Always ask or Blocked). Given, the server answers the
   * organization's tool permissions; left out, as one from before them (a 404).
   */
  teamToolPermissions?: readonly { toolRef: string; level: string }[];
};

/**
 * The approvals a server serves today with nothing set: approval modes, no rules, no action levels.
 * For a screen's fake that answers every read the screen makes: an app's Tools list reads these to
 * offer each action's level, and Settings and Admin read them too.
 */
export const TODAY_INBOX: TestInbox = {
  preferences: { mode: null },
  toolPermissions: [],
  teamToolPermissions: [],
};

/** Whether the test's server has approval modes and tool permissions. */
const hasModes = (inbox: TestInbox) =>
  inbox.preferences !== undefined && "mode" in inbox.preferences;

/** The mode a person's Bots work in, as the server works it out (approvals/auto-mode.ts). */
function effectiveMode(inbox: TestInbox) {
  if (inbox.team?.autoModeAvailable === false) return "manual";
  return inbox.preferences?.mode ?? inbox.team?.defaultMode ?? "manual";
}

const CREATED_AT = "2026-11-14T09:00:00.000Z";

/** An approval as the API answers it, with what a test left out as it is while one waits. */
export function approvalBody(request: unknown) {
  return {
    status: "pending",
    decision: null,
    result: null,
    createdAt: CREATED_AT,
    decidedAt: null,
    consumedAt: null,
    completedAt: null,
    ...(request as object),
  };
}

/** The person's approval preferences, from the inbox's switch, preferences and effective policy. */
export function approvalPreferencesBody(inbox: TestInbox) {
  const hostCommands = inbox.preferences?.hostCommands ?? "ask";
  return {
    enabled: inbox.preferences?.enabled ?? inbox.enabled ?? false,
    autoReview: inbox.preferences?.autoReview ?? false,
    hostCommands,
    effectiveHostCommands: inbox.hostCommands ?? hostCommands,
    ...(hasModes(inbox)
      ? {
          mode: inbox.preferences?.mode ?? null,
          effectiveMode: effectiveMode(inbox),
        }
      : {}),
  };
}

/** The organization's approval settings, with the defaults for what a test left out. */
export function approvalSettingsBody(inbox: TestInbox) {
  const { defaultMode, autoModeAvailable, ...team } = inbox.team ?? {};
  return {
    enforceAutoReview: false,
    customRulesEnabled: true,
    hostCommandsCap: "allow",
    actionKinds: {},
    ...team,
    ...(hasModes(inbox)
      ? {
          defaultMode: defaultMode ?? "manual",
          defaultModeSet: defaultMode != null,
          autoModeAvailable: autoModeAvailable !== false,
        }
      : {}),
  };
}

export const TOOL_PERMISSIONS_PATH = `${ME}/tool-permissions`;
/** What an admin set each app action to for everybody. */
export const TEAM_TOOL_PERMISSIONS_PATH = `${ORGANIZATION}/tool-permissions`;
const UPDATED_AT = "2026-12-14T09:30:00.000Z";

/** One stored tool permission, in the API's shape, from its ref. */
const permissionBody = (permission: { toolRef: string; level: string }) => ({
  ...permission,
  appId: permission.toolRef.slice(0, permission.toolRef.lastIndexOf("/")),
  toolName: permission.toolRef.slice(permission.toolRef.lastIndexOf("/") + 1),
  updatedAt: UPDATED_AT,
});

/** The path of a request, whatever it was made with: no origin and no query. */
function pathOf(input: unknown): string {
  const text =
    input instanceof Request
      ? input.url
      : input instanceof URL
        ? input.href
        : String(input);
  return new URL(text, "http://openbot.test").pathname;
}

/**
 * An answer the API's contract allows, or the test fails here. The server checks every answer it
 * sends against the same schema, generated from api/openapi.yaml, so a fake holding a status the
 * API never sends, or missing a field it always sends, is a fake of nothing.
 */
function served(schema: ZodType, body: unknown, status = 200): Response {
  const checked = schema.safeParse(body);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    // Said as well as thrown: the app turns a failed read into an empty screen, which a test then
    // reports as a missing row, far from the fake that caused it.
    const message = `A test's approvals answer is not one the API sends: ${issue?.path.join(".") ?? ""}: ${issue?.message ?? "invalid"}. Got ${JSON.stringify(body).slice(0, 400)}`;
    console.error(message);
    throw new Error(message);
  }
  return NativeResponse.json(checked.data as object, { status });
}

/** One page holding the whole list, which is how the server answers a short one. */
const page = (schema: ZodType, name: string, items: readonly unknown[]) =>
  served(schema, { [name]: items, nextCursor: null });

/**
 * The API's answer to one of the seven reads the inbox is made of, from the inbox a test describes,
 * or undefined when the request is not one of them.
 */
export function approvalInboxResponse(
  input: unknown,
  inbox: TestInbox = {},
): Response | undefined {
  const path = pathOf(input);
  if (path === APPROVALS_PATH)
    return page(
      contract.ListApprovalsResponse,
      "approvals",
      (inbox.requests ?? []).map(approvalBody),
    );
  if (path === QUESTIONS_PATH)
    return page(
      contract.ListQuestionsResponse,
      "questions",
      (inbox.questions ?? []).map((question) => ({
        // The Bot whose conversation it belongs to is the Bot that asked, unless a test says so.
        conversationBotId: (question as { botId?: string }).botId,
        createdAt: CREATED_AT,
        ...(question as object),
      })),
    );
  if (path === APPROVAL_PREFERENCES_PATH)
    return served(
      contract.GetApprovalPreferencesResponse,
      approvalPreferencesBody(inbox),
    );
  if (path === PERSON_APPROVAL_RULES_PATH)
    return page(
      contract.ListPersonApprovalRulesResponse,
      "approvalRules",
      (inbox.rules ?? []).map((rule) => ({
        account: null,
        kind: null,
        createdAt: CREATED_AT,
        ...(rule as object),
      })),
    );
  if (path === CONVERSATION_GRANTS_PATH) {
    // With `conversationId`, only that conversation's answers, as the server answers it.
    const conversation = new URL(
      String(input instanceof Request ? input.url : input),
      "http://openbot.test",
    ).searchParams.get("conversationId");
    return page(
      contract.ListConversationGrantsResponse,
      "conversationGrants",
      (inbox.conversationGrants ?? []).filter(
        (grant) =>
          conversation === null ||
          (grant as { threadId?: string }).threadId === conversation,
      ),
    );
  }
  if (path === APPROVAL_SETTINGS_PATH)
    return served(
      ruleContract.GetApprovalSettingsResponse,
      approvalSettingsBody(inbox),
    );
  if (path === APPROVAL_RULES_PATH)
    return page(
      ruleContract.ListApprovalRulesResponse,
      "approvalRules",
      (inbox.teamRules ?? []).map((rule) => ({
        createdBy: null,
        createdAt: CREATED_AT,
        ...(rule as object),
      })),
    );
  // A server from before tool permissions has no such route: it answers as any unknown one.
  if (path === TOOL_PERMISSIONS_PATH && hasModes(inbox))
    return page(
      contract.ListToolPermissionsResponse,
      "toolPermissions",
      (inbox.toolPermissions ?? []).map(permissionBody),
    );
  if (path === TEAM_TOOL_PERMISSIONS_PATH && inbox.teamToolPermissions)
    return page(
      ruleContract.ListOrganizationToolPermissionsResponse,
      "toolPermissions",
      inbox.teamToolPermissions.map(permissionBody),
    );
  return undefined;
}

/** How a conversation asks, as the API answers it. */
export function approvalModeResponse(asksEveryStep: boolean): Response {
  return served(contract.GetApprovalModeResponse, { asksEveryStep });
}

/** Every approval the person was asked in one conversation, by its thread. */
export const conversationApprovalsPath = (threadId: string) =>
  `${ME}/conversations/${segment(threadId)}/approvals`;

/** One conversation's approvals, as the API answers them: on one page, newest first. */
export function conversationApprovalsResponse(
  requests: readonly unknown[],
): Response {
  return page(
    contract.ListConversationApprovalsResponse,
    "approvals",
    requests.map(approvalBody),
  );
}

/** A write that answers nothing: a question dismissed, a rule or a conversation approval removed. */
export function noContentResponse(): Response {
  return new NativeResponse(null, { status: 204 });
}

/**
 * The API's answer to one of the approval writes, in the shape the server gives it, or undefined
 * when the request is not one of them: a decided approval, an answered question, the saved
 * preferences, settings or rule, and nothing at all for a dismissal or a removal.
 */
export function approvalWriteResponse(
  input: unknown,
  init: { method?: string; body?: unknown } | undefined,
  inbox: TestInbox = {},
): Response | undefined {
  const path = pathOf(input);
  const method = (
    input instanceof Request ? input.method : (init?.method ?? "GET")
  ).toUpperCase();
  if (method === "GET") return undefined;
  const body = (
    typeof init?.body === "string" ? JSON.parse(init.body) : {}
  ) as Record<string, unknown>;
  const decided = /\/approvals\/([^/]+)\/decide$/.exec(path);
  if (path.startsWith(`${APPROVALS_PATH}/`) && decided) {
    const id = decodeURIComponent(decided[1] ?? "");
    const request =
      (inbox.requests ?? []).find(
        (one) => (one as { id?: string }).id === id,
      ) ?? {};
    return served(contract.DecideApprovalResponse, {
      action: {
        botId: "bot",
        toolRef: "tool",
        effect: "write",
        scope: "*",
        threadId: "thread",
      },
      ...approvalBody(request),
      id,
      status: body.decision === "deny" ? "denied" : "approved",
      decision: body.decision,
      decidedAt: CREATED_AT,
    });
  }
  const question = /\/questions\/([^/]+)\/(respond|dismiss)$/.exec(path);
  if (path.startsWith(`${QUESTIONS_PATH}/`) && question)
    return question[2] === "dismiss"
      ? noContentResponse()
      : served(contract.RespondToQuestionResponse, {
          id: decodeURIComponent(question[1] ?? ""),
          continueHere: false,
        });
  if (path === APPROVAL_PREFERENCES_PATH) {
    // As the server refuses it: auto where the organization turned it off.
    if (body.mode === "auto" && inbox.team?.autoModeAvailable === false)
      return problemResponse(
        400,
        "Your organization has turned auto mode off, so your Bots ask you.",
      );
    const { mode, ...rest } = body;
    const after: TestInbox =
      mode === undefined
        ? inbox
        : {
            ...inbox,
            preferences: {
              ...inbox.preferences,
              mode: mode as "manual" | "auto" | null,
            },
          };
    return served(contract.UpdateApprovalPreferencesResponse, {
      ...approvalPreferencesBody(after),
      ...rest,
    });
  }
  if (path === APPROVAL_SETTINGS_PATH) {
    const { defaultMode, autoModeAvailable, ...rest } = body;
    return served(ruleContract.UpdateApprovalSettingsResponse, {
      ...approvalSettingsBody({
        ...inbox,
        team: {
          ...inbox.team,
          ...(defaultMode === undefined
            ? {}
            : { defaultMode: defaultMode as "manual" | "auto" | null }),
          ...(autoModeAvailable === undefined
            ? {}
            : { autoModeAvailable: autoModeAvailable as boolean }),
        },
      }),
      ...rest,
    });
  }
  const tool = /\/tool-permissions\/([^/]+)\/([^/]+)$/.exec(path);
  if (
    path.startsWith(`${TEAM_TOOL_PERMISSIONS_PATH}/`) &&
    tool &&
    method === "PUT"
  ) {
    const appId = decodeURIComponent(tool[1] ?? "");
    const toolName = decodeURIComponent(tool[2] ?? "");
    return served(ruleContract.SetOrganizationToolPermissionResponse, {
      toolRef: `${appId}/${toolName}`,
      appId,
      toolName,
      level: body.level,
      updatedAt: UPDATED_AT,
    });
  }
  if (
    path.startsWith(`${TOOL_PERMISSIONS_PATH}/`) &&
    tool &&
    method === "PUT"
  ) {
    const appId = decodeURIComponent(tool[1] ?? "");
    const toolName = decodeURIComponent(tool[2] ?? "");
    return served(contract.SetToolPermissionResponse, {
      toolRef: `${appId}/${toolName}`,
      appId,
      toolName,
      level: body.level,
      updatedAt: UPDATED_AT,
    });
  }
  const person = path.startsWith(PERSON_APPROVAL_RULES_PATH);
  if (person || path.startsWith(APPROVAL_RULES_PATH)) {
    if (method === "DELETE") return noContentResponse();
    const id = path.split("/").at(-1) ?? "";
    const rule = {
      id: method === "POST" ? "rule-new" : decodeURIComponent(id),
      botId: "*",
      toolRef: "*",
      effect: "*",
      scope: "*",
      behaviour: "ask",
      ...(person ? { account: null, kind: null } : { createdBy: null }),
      createdAt: CREATED_AT,
      ...body,
    };
    const created = method === "POST";
    return served(
      person
        ? created
          ? contract.CreatePersonApprovalRuleResponse
          : contract.UpdatePersonApprovalRuleResponse
        : created
          ? ruleContract.CreateApprovalRuleResponse
          : ruleContract.UpdateApprovalRuleResponse,
      rule,
      created ? 201 : 200,
    );
  }
  if (path.startsWith(`${CONVERSATION_GRANTS_PATH}/`) && method === "DELETE")
    return noContentResponse();
  return undefined;
}

/** A refusal as the API answers one: problem details, with the sentence a person reads in `detail`. */
export function problemResponse(status: number, detail: string): Response {
  return new NativeResponse(
    JSON.stringify({
      type: "https://open.bot/errors/validation-error",
      title: "Request validation failed.",
      status,
      detail,
      code: "VALIDATION_ERROR",
      category: "validation",
      retryable: false,
      requestId: "req_test",
      traceId: "trace_test",
    }),
    { status, headers: { "content-type": "application/problem+json" } },
  );
}

/**
 * The API's answer to a computer step, from what a test's gate decided, written as the step's three
 * outcomes used to be told apart: a result (done), a 202 (waiting for the person's approval), a 409
 * saying a person has the computer (held). All three are answers now, sent with 200 and an
 * `outcome`; anything else the gate refused is a problem carrying its sentence.
 */
export async function computerStepResponse(
  decided: Response,
): Promise<Response> {
  const body = ((await decided.json().catch(() => null)) ?? {}) as Record<
    string,
    unknown
  >;
  if (decided.status === 202)
    return served(contract.RunComputerStepResponse, {
      outcome: "waiting",
      ...(typeof body.approvalId === "string"
        ? { approvalId: body.approvalId }
        : {}),
      reason:
        typeof body.reason === "string"
          ? body.reason
          : "This action is waiting for your approval.",
    });
  if (decided.status === 409 && body.humanHasControl === true)
    return served(contract.RunComputerStepResponse, {
      outcome: "held",
      ...body,
    });
  if (!decided.ok)
    return problemResponse(
      decided.status,
      typeof body.error === "string" ? body.error : "That did not work.",
    );
  return served(contract.RunComputerStepResponse, {
    outcome: "done",
    ...("result" in body ? { result: body.result } : {}),
  });
}
