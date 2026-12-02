import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import {
  createApprovalRule as createOrganizationRule,
  deleteApprovalRule as deleteOrganizationRule,
  getApprovalSettings,
  listApprovalRules,
  updateApprovalSettings,
  updateApprovalRule as updateOrganizationRule,
} from "@/lib/api/generated/approval-rules/approval-rules";
import {
  createPersonApprovalRule,
  decideApproval as decideApprovalRequest,
  deleteConversationGrant,
  deletePersonApprovalRule,
  dismissQuestion,
  getApprovalMode,
  getApprovalPreferences,
  listApprovals,
  listConversationApprovals,
  listConversationGrants,
  listPersonApprovalRules,
  listQuestions,
  respondToQuestion,
  updateApprovalPreferences,
  updatePersonApprovalRule,
} from "@/lib/api/generated/approvals/approvals";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { taskKeys } from "@/lib/tasks/queries";

/** The person asking: every approval, question, preference and rule here is their own. */
const ME = "me";
/** A key for one write, so a retry of it is recognised as the same write. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/** Every page of a list, for a screen that shows all of it. */
async function everyPage<T>(
  read: (cursor: string | undefined) => Promise<{
    items: T[];
    nextCursor: string | null;
  }>,
): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    items.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return items;
}
export type ApprovalDecision =
  | "allow_once"
  | "allow_conversation"
  | "allow_always"
  | "deny"
  | "handled";
export type RuleBehaviour = "allow" | "pre_approved" | "ask" | "hand_off";
/** The kinds of action OpenBot asks about by name, as server/src/approvals/types.ts lists them. */
export type ActionKind =
  | "deleting"
  | "sending"
  | "sharing"
  | "publishing"
  | "payments"
  | "credentials"
  | "security_settings";
/** What the admin lets members do about a kind: open, ask every time, or leave it to them. */
export type ActionKindPolicy = "open" | "ask" | "hand_off";
/**
 * One "Allow for this conversation": what it allows, and in which conversation. Drawn in that
 * conversation, with a way to turn it off.
 */
export type ConversationGrant = {
  id: string;
  threadId: string;
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  account?: string;
  kind?: ActionKind;
  createdAt: string;
};
export type HostCommandPolicy = "ask" | "allow" | "never";
export type ApprovalRuleInput = {
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  behaviour: RuleBehaviour;
};
export type ApprovalRuleRow = ApprovalRuleInput & {
  id: string;
  /** The one account at the app a saved rule is for, where the person holds several. */
  account?: string | null;
};
export const BEHAVIOUR_LABELS: Record<RuleBehaviour, string> = {
  allow: "Take action without asking",
  pre_approved: "Take action if pre-approved",
  ask: "Ask before taking action",
  hand_off: "Hand off to you",
};
export type ApprovalInboxData = {
  enabled: boolean;
  requests: {
    id: string;
    status: string;
    createdAt: string;
    /** When the person (or a rule) decided it; null while it waits. */
    decidedAt?: string | null;
    /** What the person answered; null while it waits. */
    decision?: ApprovalDecision | null;
    /**
     * Set when the conversation could not be carried on after this was decided: whether the action
     * was done, the sentence that says so, and the answer the Bot never received.
     */
    left?: { done: boolean; message: string; answer: string };
    action: {
      botId: string;
      toolRef: string;
      effect: string;
      scope: string;
      threadId: string;
      toolCallId?: string;
      args?: unknown;
      target?: unknown;
      /** Which of the person's accounts at the app, where they hold several. */
      account?: string;
      policy?: {
        behaviour: "allow" | "ask" | "hand_off" | "deny";
        source: string;
        reason: string;
        kind?: ActionKind;
        /** The admin set this kind to ask every time: Allow once and Deny only. */
        closed?: boolean;
      };
    };
  }[];
  rules: ApprovalRuleRow[];
  teamRules: ApprovalRuleRow[];
  /** "Allow for this conversation" answers still in force, in every conversation. */
  conversationGrants?: ConversationGrant[];
  preferences?: {
    enabled: boolean;
    autoReview: boolean;
    hostCommands: HostCommandPolicy;
  };
  team?: {
    enforceAutoReview: boolean;
    customRulesEnabled: boolean;
    hostCommandsCap: HostCommandPolicy;
    /** The kinds the admin closed. A kind not named is open. */
    actionKinds?: Partial<Record<ActionKind, ActionKindPolicy>>;
  };
  /** The member's command policy after the team cap. */
  hostCommands?: HostCommandPolicy;
  questions: {
    id: string;
    botId: string;
    /** The Bot whose conversation this belongs to: for a hand-off, the Bot that handed it on. */
    conversationBotId?: string;
    threadId: string;
    /** The conversation it was asked in, which is where it is answered. */
    channelId?: string;
    question: string;
    why?: string;
    /** The separate decisions inside the question, each answered on its own. */
    parts?: { header: string; question: string; options?: string[] }[];
    createdAt: string;
  }[];
};
/**
 * The answers the Bot never received, by the call each belongs to: actions decided whose
 * conversation could not be carried on (`left`). Sent with the next message in place of "no result
 * came back", so the Bot knows a post it asked for went out and does not make it again.
 */
export function leftAnswers(
  inbox: ApprovalInboxData | undefined,
): ReadonlyMap<string, string> {
  const answers = new Map<string, string>();
  for (const request of inbox?.requests ?? [])
    if (request.left && request.action.toolCallId)
      answers.set(request.action.toolCallId, request.left.answer);
  return answers;
}

export const approvalInboxOptions = () =>
  queryOptions({
    queryKey: ["approvals"],
    /*
     * One inbox for the screens, read from the API's separate resources: what waits on the person,
     * what they set for themselves, and what the organization set for everybody. Each list is read
     * to its last page.
     */
    queryFn: async ({ signal }): Promise<ApprovalInboxData> => {
      const options = {
        signal,
        fallback: "Your approvals could not be loaded.",
      };
      const page = (cursor: string | undefined) => ({
        limit: 100,
        ...(cursor ? { cursor } : {}),
      });
      const [
        requests,
        questions,
        preferences,
        rules,
        conversationGrants,
        team,
        teamRules,
      ] = await Promise.all([
        everyPage(async (cursor) => {
          const answer = await listApprovals(
            organizationId(),
            ME,
            page(cursor),
            options,
          );
          return { items: answer.approvals, nextCursor: answer.nextCursor };
        }),
        everyPage(async (cursor) => {
          const answer = await listQuestions(
            organizationId(),
            ME,
            page(cursor),
            options,
          );
          return { items: answer.questions, nextCursor: answer.nextCursor };
        }),
        getApprovalPreferences(organizationId(), ME, options),
        everyPage(async (cursor) => {
          const answer = await listPersonApprovalRules(
            organizationId(),
            ME,
            page(cursor),
            options,
          );
          return { items: answer.approvalRules, nextCursor: answer.nextCursor };
        }),
        everyPage(async (cursor) => {
          const answer = await listConversationGrants(
            organizationId(),
            ME,
            page(cursor),
            options,
          );
          return {
            items: answer.conversationGrants,
            nextCursor: answer.nextCursor,
          };
        }),
        getApprovalSettings(organizationId(), options),
        everyPage(async (cursor) => {
          const answer = await listApprovalRules(
            organizationId(),
            page(cursor),
            options,
          );
          return { items: answer.approvalRules, nextCursor: answer.nextCursor };
        }),
      ]);
      return {
        enabled: preferences.enabled,
        requests,
        rules,
        teamRules,
        conversationGrants,
        preferences: {
          enabled: preferences.enabled,
          autoReview: preferences.autoReview,
          hostCommands: preferences.hostCommands,
        },
        team,
        hostCommands: preferences.effectiveHostCommands,
        questions,
      };
    },
    refetchInterval: 10_000,
  });
/** One request the person was asked, as the inbox and a conversation's own list both hold it. */
export type ApprovalRequest = ApprovalInboxData["requests"][number];

/**
 * Every request the person was asked in one conversation, by its thread, however long ago: the ones
 * waiting and every one decided, newest first.
 *
 * The inbox keeps only the person's last hundred, across every conversation, so in an older
 * conversation it no longer holds the requests its answered lines are drawn from. This reads them
 * for the one conversation on screen. Under the inbox's key, so every decision that reads the inbox
 * again reads this again too.
 */
export const conversationApprovalsQueryOptions = (threadId: string) =>
  queryOptions({
    queryKey: ["approvals", "conversation", threadId] as const,
    queryFn: ({ signal }): Promise<ApprovalRequest[]> =>
      everyPage(async (cursor) => {
        const answer = await listConversationApprovals(
          organizationId(),
          ME,
          threadId,
          { limit: 100, ...(cursor ? { cursor } : {}) },
          {
            signal,
            fallback: "This conversation's approvals could not be loaded.",
          },
        );
        return { items: answer.approvals, nextCursor: answer.nextCursor };
      }),
  });

/**
 * A request the person has decided and the server has not finished carrying on from.
 *
 * Decided (`approved` or `denied`) or started (`consumed`), the server runs the action, or tells the
 * Bot it was declined, and then picks the conversation up where it stopped, in a turn no browser
 * streams. It marks the request `completed` only once that turn has ended. So between the two, the
 * conversation is the Bot's: the same fact a run on the wire is for a turn started here.
 */
const CARRYING_ON = new Set(["approved", "denied", "consumed"]);

/**
 * How long after the decision a request still counts as the server carrying on.
 *
 * The server stops a turn it carries on at five minutes (`TURN_LIMITS.turnTimeoutMs` in
 * toolkit/limits.ts), and this allows twice that, as the routine sweep does for a run. A request
 * still not `completed` after it is one the resume loop is retrying or giving up on, not a turn this
 * conversation is in, and counting it would leave "Thinking" and Stop up, and messages parked behind
 * them, for good.
 */
const CARRY_ON_MS = 2 * 5 * 60_000;

/** Whether the server is carrying this conversation on after one of its approvals was decided. */
export function carryingOnAfterApproval(
  inbox: ApprovalInboxData | undefined,
  threadId: string,
  now = Date.now(),
): boolean {
  return (inbox?.requests ?? []).some(
    (request) =>
      request.action.threadId === threadId &&
      CARRYING_ON.has(request.status) &&
      now - Date.parse(request.decidedAt ?? request.createdAt) < CARRY_ON_MS,
  );
}

/** A call whose decision the server could not carry the conversation on from, with its answer. */
export type LeftCall = { toolCallId: string; answer: string };

/**
 * The calls in this conversation whose decision the server could not carry the conversation on
 * from (`left`): it did what the person decided, or said it could not, and the turn went no further.
 * With the answer each call got, which the thread never received.
 */
export function leftInConversation(
  inbox: ApprovalInboxData | undefined,
  threadId: string,
): LeftCall[] {
  return (inbox?.requests ?? []).flatMap((request) =>
    request.left &&
    request.action.threadId === threadId &&
    request.action.toolCallId
      ? [{ toolCallId: request.action.toolCallId, answer: request.left.answer }]
      : [],
  );
}

/** A transcript message, as far as these read one. */
type TranscriptLine = {
  id: string;
  role: string;
  toolCalls?: readonly { id: string }[];
  toolCallId?: string;
};

/**
 * The transcript with each `left` call's answer drawn under it, where the thread holds none.
 *
 * The thread never received it: the turn that would have stored it is the one the server could not
 * carry on. Without it the step was drawn as still running, for good ("Send direct message" turning
 * under "Allowed once", found in the nightly soak). Only what is drawn: the next message sends the
 * Bot the same answer (`leftAnswers`).
 */
export function withLeftAnswers<Line extends TranscriptLine>(
  messages: readonly Line[],
  left: readonly LeftCall[],
): Line[] {
  if (left.length === 0) return messages as Line[];
  const answered = new Set(
    messages.flatMap((message) =>
      message.role === "tool" && message.toolCallId ? [message.toolCallId] : [],
    ),
  );
  const answers = new Map(
    left
      .filter((call) => !answered.has(call.toolCallId))
      .map((call) => [call.toolCallId, call.answer]),
  );
  if (answers.size === 0) return messages as Line[];
  return messages.flatMap((message) => {
    const calls = (message.toolCalls ?? []).filter((call) =>
      answers.has(call.id),
    );
    return [
      message,
      ...calls.map(
        (call) =>
          ({
            id: `left:${call.id}`,
            role: "tool",
            toolCallId: call.id,
            content: answers.get(call.id) ?? "",
          }) as unknown as Line,
      ),
    ];
  });
}

/**
 * Whether the conversation stopped on a call the server could not carry on from: one of `left` is
 * in it, and the person has said nothing since. Once they have (Carry on, or anything else), the
 * conversation has moved on and the turn is no longer the one that stopped.
 */
export function stoppedOnLeft(
  messages: readonly {
    role: string;
    toolCalls?: readonly { id: string }[];
    toolCallId?: string;
  }[],
  left: readonly LeftCall[],
): boolean {
  if (left.length === 0) return false;
  const ids = new Set(left.map((call) => call.toolCallId));
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role === "user") return false;
    if (
      (message.toolCallId !== undefined && ids.has(message.toolCallId)) ||
      message.toolCalls?.some((call) => ids.has(call.id))
    )
      return true;
  }
  return false;
}

/** Whether a conversation asks before every step, by its thread. Its own root: see below. */
export const approvalThreadKeys = {
  all: ["approval-thread"] as const,
  detail: (threadId: string) => ["approval-thread", threadId] as const,
};
/**
 * Whether this conversation asks before every step, which a task's started from a check-in does, as
 * the server's gate decides it. Never stale: a conversation is a task's from the moment it exists,
 * or never. Kept apart from `["approvals"]`, which every decision invalidates.
 */
export const threadAsksEveryStepQueryOptions = (threadId: string) =>
  queryOptions({
    queryKey: approvalThreadKeys.detail(threadId),
    queryFn: async ({ signal }): Promise<boolean> =>
      (
        await getApprovalMode(organizationId(), ME, threadId, {
          signal,
          fallback: "This conversation's approvals could not be checked.",
        })
      ).asksEveryStep,
    staleTime: Number.POSITIVE_INFINITY,
  });
export const decideApproval = (id: string, decision: ApprovalDecision) =>
  decideApprovalRequest(organizationId(), ME, id, { decision }, once(), {
    fallback: "Your decision could not be saved.",
  });
export const revokeConversationGrant = (id: string) =>
  deleteConversationGrant(organizationId(), ME, id, once(), {
    fallback: "Couldn't turn that off. Try again.",
  });
export const revokeApprovalRule = (id: string) =>
  deletePersonApprovalRule(organizationId(), ME, id, once(), {
    fallback: "The permission could not be revoked.",
  });
export const setApprovalEnabled = (enabled: boolean) =>
  setApprovalPreferences({ enabled });
export const setApprovalPreferences = (input: {
  enabled?: boolean;
  autoReview?: boolean;
  hostCommands?: HostCommandPolicy;
}) =>
  updateApprovalPreferences(organizationId(), ME, input, once(), {
    fallback: "Your approval preference could not be saved.",
  });
export const createApprovalRule = (input: ApprovalRuleInput) =>
  createPersonApprovalRule(organizationId(), ME, input, once(), {
    fallback: "The rule could not be saved.",
  });
export const setTeamApprovalSettings = (input: {
  enforceAutoReview?: boolean;
  customRulesEnabled?: boolean;
  hostCommandsCap?: HostCommandPolicy;
  actionKinds?: Partial<Record<ActionKind, ActionKindPolicy>>;
}) =>
  updateApprovalSettings(organizationId(), input, once(), {
    fallback: "The organization setting could not be saved.",
  });
export const createTeamApprovalRule = (input: ApprovalRuleInput) =>
  createOrganizationRule(organizationId(), input, once(), {
    fallback: "The organization rule could not be saved.",
  });
export const revokeTeamApprovalRule = (id: string) =>
  deleteOrganizationRule(organizationId(), id, once(), {
    fallback: "The organization rule could not be removed.",
  });
/**
 * Answer a question a Bot asked. Given in the open conversation (`inConversation`), it may be that
 * conversation's to carry on: true means the question is closed and the conversation runs the answer
 * as its own next turn; false means the server resumes the run that asked.
 */
export const answerPersonQuestion = async (
  id: string,
  response: string,
  inConversation = false,
) =>
  (
    await respondToQuestion(
      organizationId(),
      ME,
      id,
      inConversation ? { response, inConversation } : { response },
      once(),
      { fallback: "Your answer could not be saved." },
    )
  ).continueHere === true;
export const dismissPersonQuestion = (id: string) =>
  dismissQuestion(organizationId(), ME, id, once(), {
    fallback: "Couldn't dismiss that question.",
  });
export const updateApprovalRule = (
  id: string,
  input: Partial<ApprovalRuleInput>,
) =>
  updatePersonApprovalRule(organizationId(), ME, id, input, once(), {
    fallback: "The rule could not be changed.",
  });
export const updateTeamApprovalRule = (
  id: string,
  input: Partial<ApprovalRuleInput>,
) =>
  updateOrganizationRule(organizationId(), id, input, once(), {
    fallback: "The organization rule could not be changed.",
  });

/** The inbox's key, which every approval write invalidates: requests, rules and settings alike. */
export const approvalsKey = ["approvals"] as const;
const settle = (queryClient: QueryClient) => () =>
  queryClient.invalidateQueries({ queryKey: approvalsKey });

export const approvalPreferencesMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: setApprovalPreferences,
    onSettled: settle(queryClient),
  });
export const createApprovalRuleMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: createApprovalRule,
    onSettled: settle(queryClient),
  });
export const updateApprovalRuleMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, behaviour }: { id: string; behaviour: RuleBehaviour }) =>
      updateApprovalRule(id, { behaviour }),
    onSettled: settle(queryClient),
  });
/** Turn off one "Allow for this conversation": the next such action there asks again. */
export const revokeConversationGrantMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: revokeConversationGrant,
    onSettled: settle(queryClient),
  });
export const revokeApprovalRuleMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: revokeApprovalRule,
    onSettled: settle(queryClient),
  });
export const teamApprovalSettingsMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: setTeamApprovalSettings,
    onSettled: settle(queryClient),
  });
export const createTeamApprovalRuleMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: createTeamApprovalRule,
    onSettled: settle(queryClient),
  });
export const updateTeamApprovalRuleMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: ({ id, behaviour }: { id: string; behaviour: RuleBehaviour }) =>
      updateTeamApprovalRule(id, { behaviour }),
    onSettled: settle(queryClient),
  });
export const revokeTeamApprovalRuleMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: revokeTeamApprovalRule,
    onSettled: settle(queryClient),
  });
/** Allow once, for this conversation or always, deny, or "I did it myself" on one waiting action. */
export const decideApprovalMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, choice }: { id: string; choice: ApprovalDecision }) =>
      decideApproval(id, choice),
    /*
     * The badge that counted it is read again at once, as for an answered question: left to its
     * poll, it kept the old count for seconds beside a board that already showed the new one.
     */
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: botLifecycleKeys.attention,
      });
      return settle(queryClient)();
    },
  });
/** Answer a question a Bot asked mid-run; the run resumes with the answer. */
export const answerPersonQuestionMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({
      id,
      response,
      inConversation,
    }: {
      id: string;
      response: string;
      inConversation?: boolean;
    }) => answerPersonQuestion(id, response, inConversation),
    /*
     * Answered is answered, whatever the turn that carries the answer comes to: the question's card
     * goes at once, and the badge that counted it is read again rather than on its next poll.
     */
    onSuccess: (_continueHere, { id }) => {
      queryClient.setQueryData<ApprovalInboxData>(approvalsKey, (inbox) =>
        inbox
          ? {
              ...inbox,
              questions: inbox.questions.filter(
                (question) => question.id !== id,
              ),
            }
          : inbox,
      );
      void queryClient.invalidateQueries({
        queryKey: botLifecycleKeys.attention,
      });
      return settle(queryClient)();
    },
  });

/**
 * Put a question down unanswered. What it moves is read again: the inbox that held it, the badge
 * that counted it, and the tasks, since a task waiting on it moves on too. It used to read every
 * query on screen again, the Bots, the conversations and the routines among them.
 */
export const dismissPersonQuestionMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: ({ id }: { id: string }) => dismissPersonQuestion(id),
    onSuccess: () =>
      Promise.all([
        settle(queryClient)(),
        queryClient.invalidateQueries({ queryKey: botLifecycleKeys.attention }),
        queryClient.invalidateQueries({ queryKey: taskKeys.all }),
      ]),
  });

/**
 * Whether a rule's Bot field covers this Bot, matched the way the server matches it (`policy.ts`):
 * `*` is anything, and a `*` inside a value is any run of characters.
 */
export function ruleCoversBot(pattern: string, agentId: string): boolean {
  if (pattern === "*") return true;
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`, "s").test(agentId);
}
