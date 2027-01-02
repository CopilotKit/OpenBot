import {
  mutationOptions,
  type QueryClient,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  createApprovalRule as createOrganizationRule,
  deleteApprovalRule as deleteOrganizationRule,
  getApprovalSettings,
  listApprovalRules,
  listOrganizationToolPermissions,
  setOrganizationToolPermission,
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
  getGetApprovalPictureUrl,
  getApprovalPreferences,
  getBotApprovalMode,
  listApprovals,
  listConversationApprovals,
  listConversationGrants,
  listPersonApprovalRules,
  listQuestions,
  listToolPermissions,
  respondToQuestion,
  setToolPermission,
  updateApprovalMode,
  updateApprovalPreferences,
  updateBotApprovalMode,
  updatePersonApprovalRule,
} from "@/lib/api/generated/approvals/approvals";
import type {
  ApprovalModeChoice,
  ApprovalPicture,
  BotApprovalMode,
  ConversationSkipApprovals,
  OrganizationToolPermission,
  OrganizationToolPermissionLevel,
  ToolPermission,
  ToolPermissionLevel,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { withoutStandIns } from "@/lib/copilot/repair-history";
import { apiUrl } from "@/lib/embed/config";
import { inBackground } from "@/lib/in-background";
import { hinted } from "@/lib/live/hinted";
import { optimistically } from "@/lib/optimistic";
import { taskKeys } from "@/lib/tasks/queries";
import type {
  ApprovalRuleChange,
  UpdateApprovalPreferencesRequest,
  UpdateApprovalSettingsRequest,
} from "@/lib/api/generated/model";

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
/** The kinds of action OpenBot asks about by name, as the server lists them. */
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
/**
 * How a person's Bots get a go-ahead for what would ask: on a card (`manual`), or from OpenBot's
 * safety check (`auto`). A mode this app doesn't know is read as manual, as the spec says.
 */
export type ApprovalMode = ApprovalModeChoice;
export const approvalModeOf = (
  mode: string | null | undefined,
): ApprovalMode => (mode === "auto" ? "auto" : "manual");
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
  /**
   * The rule a Bot keeps after a move until the person confirms the move. Absent from servers that
   * don't send it, where the rule reads as any other.
   */
  moveHold?: boolean;
};
export const BEHAVIOUR_LABELS: Record<RuleBehaviour, string> = {
  allow: "Take action without asking",
  pre_approved: "Take action if pre-approved",
  ask: "Ask before taking action",
  hand_off: "Hand off to you",
};
/**
 * What waits on the person and what they decided lately: the live half of the inbox, read again on
 * the server's `approvals` hint ({@link approvalQueueOptions}).
 */
export type ApprovalQueueData = {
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
     * was done, the sentence that says so, the answer the Bot never received, and why (`kind`,
     * missing from a server from before it said so).
     */
    left?: { done: boolean; message: string; answer: string; kind?: string };
    /**
     * The answers the server takes on it, in the order a card offers them: what every card offers
     * (`offeredChoices` in shared/standing-rule.ts), which leaves off one this app doesn't know.
     * Missing from a server from before it said.
     */
    allowedDecisions?: string[];
    action: {
      botId: string;
      toolRef: string;
      effect: string;
      scope: string;
      threadId: string;
      toolCallId?: string;
      args?: unknown;
      target?: unknown;
      /** The screenshots it sends. Their bytes are held only while it waits ({@link approvalPictureAddress}). */
      pictures?: ApprovalPicture[];
      /** Which of the person's accounts at the app, where they hold several. */
      account?: string;
      policy?: {
        behaviour: "allow" | "ask" | "hand_off" | "deny";
        source: string;
        reason: string;
        kind?: ActionKind;
        /** The admin set this kind to ask every time: Allow once and Deny only. */
        closed?: boolean;
        /** A link the Bot found: the website "Allow all for this website" allows in this conversation. */
        site?: string;
      };
    };
  }[];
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
 * What the person set for themselves and what the organization set for everybody: the settings half
 * of the inbox, read once and again only when one of them is changed here
 * ({@link approvalSettingsOptions}).
 */
export type ApprovalSettingsData = {
  enabled: boolean;
  rules: ApprovalRuleRow[];
  teamRules: ApprovalRuleRow[];
  preferences?: {
    enabled: boolean;
    autoReview: boolean;
    hostCommands: HostCommandPolicy;
    /**
     * The mode the person chose, or null when they follow the organization's default. Undefined
     * from a server without approval modes, which offers no choice of mode.
     */
    mode?: ApprovalMode | null;
    /** The mode their Bots work in now. Undefined from a server without approval modes. */
    effectiveMode?: ApprovalMode;
  };
  team?: {
    enforceAutoReview: boolean;
    customRulesEnabled: boolean;
    hostCommandsCap: HostCommandPolicy;
    /** The kinds the admin closed. A kind not named is open. */
    actionKinds?: Partial<Record<ActionKind, ActionKindPolicy>>;
    /** A member's mode until they choose one. Undefined from a server without approval modes. */
    defaultMode?: ApprovalMode;
    /** Whether an admin chose `defaultMode`; false is OpenBot's own default. */
    defaultModeSet?: boolean;
    /** Whether members may work in auto. False holds everybody to manual. */
    autoModeAvailable?: boolean;
    /** Whether members may skip approvals. Undefined from a server without Skip approvals. */
    skipApprovalsAvailable?: boolean;
    /** Whether an admin chose it; false is OpenBot's own default for the plan. */
    skipApprovalsAvailableSet?: boolean;
  };
  /** The member's command policy after the team cap. */
  hostCommands?: HostCommandPolicy;
};
/**
 * The answers the Bot never received, by the call each belongs to: actions decided whose
 * conversation could not be carried on (`left`). Sent with the next message in place of "no result
 * came back", so the Bot knows a post it asked for went out and does not make it again.
 */
export function leftAnswers(
  inbox: Pick<ApprovalQueueData, "requests"> | undefined,
): ReadonlyMap<string, string> {
  const answers = new Map<string, string>();
  for (const request of inbox?.requests ?? [])
    if (request.left && request.action.toolCallId)
      answers.set(request.action.toolCallId, request.left.answer);
  return answers;
}

/** The calls in this conversation the person answered and the server has not finished. */
export function callsBeingCarriedOn(
  inbox: Pick<ApprovalQueueData, "requests"> | undefined,
  threadId: string,
): string[] {
  return (inbox?.requests ?? []).flatMap((request) =>
    request.action.threadId === threadId &&
    request.action.toolCallId &&
    CARRYING_ON.has(request.status)
      ? [request.action.toolCallId]
      : [],
  );
}

/** The inbox's keys. Every approval write invalidates the root: the queue, the settings and the grants. */
export const approvalKeys = {
  all: ["approvals"] as const,
  queue: ["approvals", "queue"] as const,
  settings: ["approvals", "settings"] as const,
  grants: ["approvals", "grants"] as const,
  /** One conversation's answers, under `grants`, so what refreshes them refreshes these. */
  conversationGrants: (threadId: string) =>
    ["approvals", "grants", threadId] as const,
  /** Whether one conversation skips approvals, by its thread. */
  conversationSkip: (threadId: string) =>
    ["approvals", "skip", threadId] as const,
  /** Whether one Bot skips approvals in the person's own conversations with it. */
  botSkip: (botId: string) => ["approvals", "bot-skip", botId] as const,
  conversations: ["approvals", "conversation"] as const,
  conversation: (threadId: string) =>
    ["approvals", "conversation", threadId] as const,
};

/**
 * Every read of what waits on the person, and none of their settings: what a Bot asking something
 * changes. The queue, each conversation's own list, and the conversation grants a decision makes.
 */
export const approvalsWaiting = {
  queryKey: approvalKeys.all,
  predicate: (query: { queryKey: readonly unknown[] }) =>
    query.queryKey[1] !== "settings",
};

const page = (cursor: string | undefined) => ({
  limit: 100,
  ...(cursor ? { cursor } : {}),
});

/**
 * What waits on the person, and what they decided lately: their approvals and their questions.
 *
 * READ ON THE SERVER'S WORD. It used to be one read of seven lists, each to its last page, every ten
 * seconds (every two while a Bot carried a conversation on), and again on every approval card's mount:
 * 42 requests a minute from an idle tab, 210 during a carry-on. Now the two lists that move are their
 * own read, kept until the server's `approvals` hint says they changed (`lib/live/hinted.ts`), and the
 * settings ({@link approvalSettingsOptions}) are read once.
 */
export const approvalQueueOptions = () =>
  queryOptions({
    queryKey: approvalKeys.queue,
    queryFn: async ({ signal }): Promise<ApprovalQueueData> => {
      const options = {
        signal,
        fallback: "Your approvals could not be loaded.",
      };
      const [requests, questions] = await Promise.all([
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
      ]);
      return { requests, questions };
    },
    ...hinted("approvals"),
  });

/**
 * What the person set for themselves and what the organization set for everybody: their preferences
 * and rules, and the organization's settings and rules. They change when somebody changes them, and
 * every write that does invalidates {@link approvalKeys.all}, so they are read once and kept.
 */
export const approvalSettingsOptions = () =>
  queryOptions({
    queryKey: approvalKeys.settings,
    queryFn: async ({ signal }): Promise<ApprovalSettingsData> => {
      const options = {
        signal,
        fallback: "Your approval settings could not be loaded.",
      };
      const [preferences, rules, team, teamRules] = await Promise.all([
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
        rules,
        teamRules,
        preferences: {
          enabled: preferences.enabled,
          autoReview: preferences.autoReview,
          hostCommands: preferences.hostCommands,
          // Kept missing from a server without approval modes, so no choice of mode is offered.
          ...(preferences.effectiveMode === undefined
            ? {}
            : {
                mode:
                  preferences.mode == null
                    ? null
                    : approvalModeOf(preferences.mode),
                effectiveMode: approvalModeOf(preferences.effectiveMode),
              }),
        },
        team: (({ defaultMode, ...rest }) => ({
          ...rest,
          ...(defaultMode === undefined
            ? {}
            : { defaultMode: approvalModeOf(defaultMode) }),
        }))(team),
        hostCommands: preferences.effectiveHostCommands,
      };
    },
    staleTime: Number.POSITIVE_INFINITY,
  });

/**
 * "Allow for this conversation" answers still in force in one conversation, by its thread. Made by a
 * decision, which the server announces as an `approvals` change, so read again on that hint, and by
 * every approval write here.
 *
 * Only that conversation's, asked of the server (`conversationId`). It once read the person's answers
 * in every conversation, up to the newest hundred, and kept this one's: an answer older than a
 * hundred others was in force here with no line to see it by or turn it off. A server from before
 * `conversationId` answers every conversation's, so the caller keeps its own check on the thread.
 */
export const conversationGrantsOptions = (threadId: string) =>
  queryOptions({
    queryKey: approvalKeys.conversationGrants(threadId),
    queryFn: ({ signal }): Promise<ConversationGrant[]> =>
      everyPage(async (cursor) => {
        const answer = await listConversationGrants(
          organizationId(),
          ME,
          { conversationId: threadId, ...page(cursor) },
          { signal, fallback: "Your approvals could not be loaded." },
        );
        return {
          items: answer.conversationGrants,
          nextCursor: answer.nextCursor,
        };
      }),
    ...hinted("approvals"),
  });

/** One request the person was asked, as the inbox and a conversation's own list both hold it. */
export type ApprovalRequest = ApprovalQueueData["requests"][number];

/**
 * Every request the person was asked in one conversation, by its thread, however long ago: the ones
 * waiting and every one decided, newest first.
 *
 * The inbox keeps what still waits and the person's last hundred, across every conversation, so in
 * an older conversation it no longer holds the requests its answered lines are drawn from. This
 * reads them for the one conversation on screen. Under the inbox's key, so every decision that reads
 * the inbox again reads this again too.
 */
export const conversationApprovalsQueryOptions = (threadId: string) =>
  queryOptions({
    queryKey: approvalKeys.conversation(threadId),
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
    ...hinted("approvals"),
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
 *
 * A guess, for a server that doesn't say. A step allowed while the Bot is busy can wait longer than
 * this, and a server that lists it in the conversation's work until it is done is believed over the
 * clock (`carriedByServer` in channel-chat.tsx).
 */
const CARRY_ON_MS = 2 * 5 * 60_000;

/** Whether the server is carrying this conversation on after one of its approvals was decided. */
export function carryingOnAfterApproval(
  inbox: Pick<ApprovalQueueData, "requests"> | undefined,
  threadId: string,
  now = Date.now(),
): boolean {
  return carryOnEndsAt(inbox, threadId, now) !== null;
}

/**
 * When the last carry-on of this conversation stops counting ({@link CARRY_ON_MS} after its
 * decision), or null when none counts now.
 */
export function carryOnEndsAt(
  inbox: Pick<ApprovalQueueData, "requests"> | undefined,
  threadId: string,
  now = Date.now(),
): number | null {
  let last: number | null = null;
  for (const request of inbox?.requests ?? []) {
    if (
      request.action.threadId !== threadId ||
      !CARRYING_ON.has(request.status)
    )
      continue;
    const ends =
      Date.parse(request.decidedAt ?? request.createdAt) + CARRY_ON_MS;
    if (ends > now && (last === null || ends > last)) last = ends;
  }
  return last;
}

/**
 * Whether the server is carrying this conversation on after one of its approvals was decided, from
 * the approval queue as the server's `approvals` hints keep it: a decision and the carry-on's end are
 * both announced (the request decided, then `completed`), so nothing is polled for it. It was read
 * every two seconds during a carry-on and every ten otherwise.
 *
 * The one thing no hint says is the time running out on a carry-on that never ended
 * ({@link CARRY_ON_MS}): a timer wakes the conversation when it does.
 */
export function useCarryingOnAfterApproval(threadId: string): boolean {
  const queue = useQuery(approvalQueueOptions());
  const [now, setNow] = useState(() => Date.now());
  const ends = carryOnEndsAt(queue.data, threadId, now);
  useEffect(() => {
    if (ends === null) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.max(ends - Date.now(), 0) + 50,
    );
    return () => clearTimeout(timer);
  }, [ends]);
  // A read that lands later than the last tick is judged against the time it is drawn.
  return carryingOnAfterApproval(
    queue.data,
    threadId,
    Math.max(now, Date.now()),
  );
}

/**
 * The requests of this conversation the server has finished carrying on from, as one key that
 * changes whenever another finishes.
 *
 * FOUND IN THE PARITY RUNS (PX-45): after Allow once on an email, the conversation showed neither the
 * Slack card the Bot asked next nor its last reply until the page was reloaded. Its history was read
 * again only when "carrying on" went from true to false, and a carried-on turn short enough to end
 * before the first read of the queue after the decision went straight to `completed`, so "carrying
 * on" was never true and nothing was read. A request reaching `completed` is the server's word that
 * its turn has ended, whether or not this tab saw it running.
 */
export function finishedInConversation(
  inbox: Pick<ApprovalQueueData, "requests"> | undefined,
  threadId: string,
): string {
  return (inbox?.requests ?? [])
    .filter(
      (request) =>
        request.action.threadId === threadId && request.status === "completed",
    )
    .map((request) => request.id)
    .sort()
    .join(" ");
}

/**
 * A call whose decision the server could not carry the conversation on from, with its answer, and
 * the server's sentence for what came of it and why the turn went no further (`left.message`).
 */
export type LeftCall = {
  toolCallId: string;
  answer: string;
  message: string;
  /**
   * Why the conversation went no further (`left.kind`): declined, stopped, moved_on or failed.
   * Missing from a server from before it said so.
   */
  kind?: string;
};

/**
 * How a turn the server gave up after a decision is said, by the server's `left.kind`: the model
 * declining, the person's stop, or else a failure. A kind this app doesn't know is a failure.
 */
export function leftEndingKind(
  kind: string,
): "declined" | "stopped" | "failed" {
  if (kind === "declined") return "declined";
  if (kind === "stopped") return "stopped";
  return "failed";
}

/**
 * The calls in this conversation whose decision the server could not carry the conversation on
 * from (`left`): it did what the person decided, or said it could not, and the turn went no further.
 * With the answer each call got, which the thread never received.
 */
export function leftInConversation(
  inbox: Pick<ApprovalQueueData, "requests"> | undefined,
  threadId: string,
): LeftCall[] {
  return (inbox?.requests ?? []).flatMap((request) =>
    request.left &&
    request.action.threadId === threadId &&
    request.action.toolCallId
      ? [
          {
            toolCallId: request.action.toolCallId,
            answer: request.left.answer,
            message: request.left.message,
            ...(request.left.kind ? { kind: request.left.kind } : {}),
          },
        ]
      : [],
  );
}

/**
 * The call the conversation stopped on, of those the server could not carry the conversation on
 * from: the last such call since the person last spoke. Null when there is none (`stoppedOnLeft`).
 */
export function leftStoppedOn(
  messages: readonly {
    role: string;
    toolCalls?: readonly { id: string }[];
    toolCallId?: string;
  }[],
  left: readonly LeftCall[],
): LeftCall | null {
  if (left.length === 0) return null;
  const byId = new Map(left.map((call) => [call.toolCallId, call]));
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role === "user") return null;
    if (message.toolCallId !== undefined && byId.has(message.toolCallId))
      return byId.get(message.toolCallId) ?? null;
    const call = message.toolCalls?.findLast((each) => byId.has(each.id));
    if (call) return byId.get(call.id) ?? null;
  }
  return null;
}

/** A transcript message, as far as these read one. */
type TranscriptLine = {
  id: string;
  role: string;
  toolCalls?: readonly { id: string }[];
  toolCallId?: string;
  content?: unknown;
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
  given: readonly Line[],
  left: readonly LeftCall[],
): Line[] {
  if (left.length === 0) return given as Line[];
  const messages = withoutStandIns(
    given,
    new Set(left.map((call) => call.toolCallId)),
  );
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
 * in it, and the person has said nothing since. Once they have (Continue, or anything else), the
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

/**
 * SKIP APPROVALS in one conversation: whether the person's Bots run there without asking, who said so
 * (the conversation, or the Bot's own setting), and whether it may be on at all. Null from a server
 * without it, which offers no choice.
 *
 * Read again on the server's `approvals` hint, so a page says at once what a Bot's settings tool,
 * another tab, a phone or an admin changed.
 */
export const conversationSkipQueryOptions = (threadId: string) =>
  queryOptions({
    queryKey: approvalKeys.conversationSkip(threadId),
    queryFn: async ({ signal }): Promise<ConversationSkipApprovals | null> =>
      (
        await getApprovalMode(organizationId(), ME, threadId, {
          signal,
          fallback: "This conversation's approvals could not be checked.",
        })
      ).skipApprovals ?? null,
    ...hinted("approvals"),
  });

/** True runs without asking here, false asks whatever the Bot's setting says, null follows the Bot. */
export const setConversationSkip = async (
  threadId: string,
  skipApprovals: boolean | null,
) =>
  (
    await updateApprovalMode(
      organizationId(),
      ME,
      threadId,
      { skipApprovals },
      once(),
      { fallback: "Couldn't change Skip approvals. Try again." },
    )
  ).skipApprovals ?? null;

/**
 * The choice for one conversation. Drawn from the server's answer and never before it: a page must not
 * say approvals are back while the server still lets a Bot act. While it goes, the control shows the
 * choice made and waits.
 */
export const conversationSkipMutationOptions = (
  queryClient: QueryClient,
  threadId: string,
) =>
  mutationOptions({
    mutationFn: (skip: boolean | null) => setConversationSkip(threadId, skip),
    onSuccess: async (answer) => {
      // A read sent before the change must not land after it.
      await queryClient.cancelQueries({
        queryKey: approvalKeys.conversationSkip(threadId),
      });
      queryClient.setQueryData(approvalKeys.conversationSkip(threadId), answer);
      // Turning it on closes the cards it covers.
      inBackground(queryClient.invalidateQueries({ queryKey: approvalsKey }));
    },
  });

/** Skip approvals for one Bot, in the person's own conversations with it. */
export const botSkipQueryOptions = (botId: string) =>
  queryOptions({
    queryKey: approvalKeys.botSkip(botId),
    queryFn: ({ signal }): Promise<BotApprovalMode> =>
      getBotApprovalMode(organizationId(), ME, botId, {
        signal,
        fallback: "This Bot's approvals could not be loaded.",
      }),
    ...hinted("approvals"),
  });

export const botSkipMutationOptions = (
  queryClient: QueryClient,
  botId: string,
) =>
  mutationOptions({
    mutationFn: (skipApprovals: boolean) =>
      updateBotApprovalMode(
        organizationId(),
        ME,
        botId,
        { skipApprovals },
        once(),
        { fallback: "Couldn't change Skip approvals. Try again." },
      ),
    onSuccess: async (answer) => {
      await queryClient.cancelQueries({
        queryKey: approvalKeys.botSkip(botId),
      });
      queryClient.setQueryData(approvalKeys.botSkip(botId), answer);
      inBackground(queryClient.invalidateQueries({ queryKey: approvalsKey }));
    },
  });
/** Where a screenshot a waiting request would send is read from: the person's own, gone once it is answered. */
export const approvalPictureAddress = (approvalId: string, pictureId: string) =>
  apiUrl(getGetApprovalPictureUrl(organizationId(), ME, approvalId, pictureId));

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
  /** The mode to work in, or null to follow the organization's default. */
  mode?: ApprovalMode | null;
}) =>
  updateApprovalPreferences(
    organizationId(),
    ME,
    input as UpdateApprovalPreferencesRequest,
    once(),
    {
      fallback: "Your approval preference could not be saved.",
    },
  );
export const createApprovalRule = (input: ApprovalRuleInput) =>
  createPersonApprovalRule(organizationId(), ME, input, once(), {
    fallback: "The rule could not be saved.",
  });
export const setTeamApprovalSettings = (input: {
  enforceAutoReview?: boolean;
  customRulesEnabled?: boolean;
  hostCommandsCap?: HostCommandPolicy;
  actionKinds?: Partial<Record<ActionKind, ActionKindPolicy>>;
  /** Members' mode until they choose one, or null for OpenBot's own default. */
  defaultMode?: ApprovalMode | null;
  autoModeAvailable?: boolean;
  skipApprovalsAvailable?: boolean;
}) =>
  updateApprovalSettings(
    organizationId(),
    input as UpdateApprovalSettingsRequest,
    once(),
    {
      fallback: "The organization setting could not be saved.",
    },
  );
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

/**
 * Put down every question still waiting in one conversation, for when that conversation is
 * deleted: the work that asked has ended, and a question left waiting keeps listing under Needs
 * you with an Answer button into a conversation that no longer exists. Best effort: the delete
 * has already landed, so a question that could not be read or put down stays in the inbox, where
 * it can still be dismissed, rather than reporting the delete itself as failed.
 */
export async function dismissQuestionsWaitingIn(
  channelId: string,
): Promise<void> {
  let questions: ApprovalQueueData["questions"];
  try {
    questions = await everyPage(async (cursor) => {
      const answer = await listQuestions(organizationId(), ME, page(cursor), {
        fallback: "Your questions could not be loaded.",
      });
      return { items: answer.questions, nextCursor: answer.nextCursor };
    });
  } catch {
    return;
  }
  await Promise.allSettled(
    questions
      .filter((question) => question.channelId === channelId)
      .map((question) => dismissPersonQuestion(question.id)),
  );
}

export const updateApprovalRule = (
  id: string,
  input: Partial<ApprovalRuleInput>,
) =>
  updatePersonApprovalRule(
    organizationId(),
    ME,
    id,
    input as ApprovalRuleChange,
    once(),
    {
      fallback: "The rule could not be changed.",
    },
  );
export const updateTeamApprovalRule = (
  id: string,
  input: Partial<ApprovalRuleInput>,
) =>
  updateOrganizationRule(
    organizationId(),
    id,
    input as ApprovalRuleChange,
    once(),
    {
      fallback: "The organization rule could not be changed.",
    },
  );

/** The inbox's key, which every approval write invalidates: requests, rules and settings alike. */
export const approvalsKey = approvalKeys.all;
/** Read the whole inbox again, behind the screen: the write is done when the server answers. */
const refreshInbox = (queryClient: QueryClient) =>
  inBackground(queryClient.invalidateQueries({ queryKey: approvalsKey }));

/**
 * The writes to the person's and the organization's approval settings, one key for all of them: a
 * refetch waits for the last of them in flight (`optimistically`).
 */
export const approvalSettingsWriteKey = [
  "approvals",
  "settings-write",
] as const;
/** The writes that change one rule's behaviour, and those that remove one, read by each rule's row. */
export const approvalRuleChangeKey = [
  ...approvalSettingsWriteKey,
  "rule-change",
] as const;
export const approvalRuleRemoveKey = ["approvals", "rule-remove"] as const;

/** How far each command policy lets a Bot go, so the stricter of two is the smaller. */
const HOST_REACH: Record<HostCommandPolicy, number> = {
  never: 0,
  ask: 1,
  allow: 2,
};
const stricter = (a: HostCommandPolicy, b: HostCommandPolicy) =>
  HOST_REACH[a] <= HOST_REACH[b] ? a : b;

/** A settings switch or select, drawn in its new place from the frame it is pressed in. */
const settingsWrite = <Variables>(
  queryClient: QueryClient,
  apply: (
    data: ApprovalSettingsData,
    variables: Variables,
  ) => ApprovalSettingsData,
  mutationKey: readonly unknown[] = approvalSettingsWriteKey,
) =>
  optimistically<Variables, ApprovalSettingsData>(queryClient, {
    mutationKey,
    among: approvalSettingsWriteKey,
    queryKey: approvalKeys.settings,
    apply,
    refresh: [approvalsKey],
  });

export const approvalPreferencesMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: setApprovalPreferences,
    ...settingsWrite(
      queryClient,
      (data, input: Parameters<typeof setApprovalPreferences>[0]) => {
        if (!data.preferences)
          return input.enabled === undefined
            ? data
            : { ...data, enabled: input.enabled };
        const preferences = { ...data.preferences, ...input };
        // What the person's commands come to under the organization's cap, as the server works it out.
        const cap = data.team?.hostCommandsCap;
        const hostCommands =
          input.hostCommands === undefined
            ? data.hostCommands
            : cap
              ? stricter(input.hostCommands, cap)
              : data.hostCommands === data.preferences.hostCommands
                ? input.hostCommands
                : data.hostCommands;
        // The mode their Bots work in, as the server works it out: never auto where it is off.
        if (input.mode !== undefined && preferences.effectiveMode !== undefined)
          preferences.effectiveMode =
            data.team?.autoModeAvailable === false
              ? "manual"
              : (input.mode ?? data.team?.defaultMode ?? "manual");
        return {
          ...data,
          enabled: preferences.enabled,
          preferences,
          hostCommands,
        };
      },
    ),
  });
/** A new rule in its list, from the server's answer, so the dialog closes on it. */
const addedRule =
  (queryClient: QueryClient, list: "rules" | "teamRules") =>
  (rule: unknown) => {
    queryClient.setQueryData<ApprovalSettingsData>(
      approvalKeys.settings,
      (data) =>
        data && {
          ...data,
          [list]: [
            ...data[list].filter(
              (row) => row.id !== (rule as ApprovalRuleRow).id,
            ),
            rule as ApprovalRuleRow,
          ],
        },
    );
    refreshInbox(queryClient);
  };
export const createApprovalRuleMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: createApprovalRule,
    onSuccess: addedRule(queryClient, "rules"),
  });
/** A rule's new behaviour in its list, by its id. */
const withBehaviour = (
  rules: ApprovalRuleRow[],
  { id, behaviour }: { id: string; behaviour: RuleBehaviour },
) => rules.map((rule) => (rule.id === id ? { ...rule, behaviour } : rule));
export const updateApprovalRuleMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, behaviour }: { id: string; behaviour: RuleBehaviour }) =>
      updateApprovalRule(id, { behaviour }),
    ...settingsWrite(
      queryClient,
      (data, change: { id: string; behaviour: RuleBehaviour }) => ({
        ...data,
        rules: withBehaviour(data.rules, change),
      }),
      approvalRuleChangeKey,
    ),
  });
/** Turn off one "Allow for this conversation": the next such action there asks again. */
export const revokeConversationGrantMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: revokeConversationGrant,
    // Off once the server says so: until then the allowance still applies, and its row says so.
    onSuccess: (_answer, id) => {
      queryClient.setQueryData<ConversationGrant[]>(
        approvalKeys.grants,
        (grants) => grants?.filter((grant) => grant.id !== id),
      );
      refreshInbox(queryClient);
    },
  });
/**
 * A removed rule leaves its list once the server has removed it: until then it still applies, so its
 * row stays, and says it is being removed.
 */
const removedRule = (
  queryClient: QueryClient,
  list: "rules" | "teamRules",
) => ({
  mutationKey: approvalRuleRemoveKey,
  onSuccess: (_answer: unknown, id: string) => {
    queryClient.setQueryData<ApprovalSettingsData>(
      approvalKeys.settings,
      (data) =>
        data && {
          ...data,
          [list]: data[list].filter((rule) => rule.id !== id),
        },
    );
    refreshInbox(queryClient);
  },
});
export const revokeApprovalRuleMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: revokeApprovalRule,
    ...removedRule(queryClient, "rules"),
  });
export const teamApprovalSettingsMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: setTeamApprovalSettings,
    ...settingsWrite(
      queryClient,
      (
        data,
        {
          defaultMode,
          ...input
        }: Parameters<typeof setTeamApprovalSettings>[0],
      ) =>
        data.team
          ? {
              ...data,
              team: {
                ...data.team,
                ...input,
                actionKinds: {
                  ...data.team.actionKinds,
                  ...input.actionKinds,
                },
                ...(input.skipApprovalsAvailable === undefined
                  ? {}
                  : { skipApprovalsAvailableSet: true }),
                // Null goes back to OpenBot's own default, which the next read names.
                ...(defaultMode === undefined
                  ? {}
                  : {
                      defaultMode: defaultMode ?? "manual",
                      defaultModeSet: defaultMode !== null,
                    }),
              },
            }
          : data,
    ),
  });
export const createTeamApprovalRuleMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: createTeamApprovalRule,
    onSuccess: addedRule(queryClient, "teamRules"),
  });
export const updateTeamApprovalRuleMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: ({ id, behaviour }: { id: string; behaviour: RuleBehaviour }) =>
      updateTeamApprovalRule(id, { behaviour }),
    ...settingsWrite(
      queryClient,
      (data, change: { id: string; behaviour: RuleBehaviour }) => ({
        ...data,
        teamRules: withBehaviour(data.teamRules, change),
      }),
      approvalRuleChangeKey,
    ),
  });
export const revokeTeamApprovalRuleMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: revokeTeamApprovalRule,
    ...removedRule(queryClient, "teamRules"),
  });

/** The waiting request with the server's decision in it, wherever a list holds it. */
function decided(
  queryClient: QueryClient,
  answer: { id: string } & Partial<ApprovalRequest>,
) {
  const merge = (request: ApprovalRequest): ApprovalRequest =>
    request.id === answer.id ? { ...request, ...answer } : request;
  queryClient.setQueryData<ApprovalQueueData>(
    approvalKeys.queue,
    (inbox) => inbox && { ...inbox, requests: inbox.requests.map(merge) },
  );
  queryClient.setQueriesData<ApprovalRequest[]>(
    { queryKey: approvalKeys.conversations },
    (requests) => requests?.map(merge),
  );
}

/**
 * Allow once, for this conversation or always, deny, or "I did it myself" on one waiting action.
 *
 * NEVER SHOWN DECIDED BEFORE THE SERVER SAYS SO. While the decision is out, the row's buttons wait,
 * disabled. The server's answer is the decided request, and it goes into the lists at once, so the
 * row leaves when the server has decided, not a second round trip later when every list of the
 * inbox has been read again (that read still runs, behind the screen). A refusal leaves the row as it
 * was, with the server's reason.
 */
export const decideApprovalMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: ({ id, choice }: { id: string; choice: ApprovalDecision }) =>
      decideApproval(id, choice),
    onSuccess: (answer, { id }) => markDecided(queryClient, id, answer),
  });

/**
 * The server's answer to a decision, in every list that holds the request, and the inbox and the
 * badge that counted it read again behind the screen. For every place a decision is made.
 */
export function markDecided(
  queryClient: QueryClient,
  id: string,
  answer: unknown,
) {
  decided(queryClient, { ...(answer as Partial<ApprovalRequest>), id });
  inBackground(
    queryClient.invalidateQueries({ queryKey: botLifecycleKeys.attention }),
    queryClient.invalidateQueries({ queryKey: approvalsKey }),
  );
}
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
      withoutQuestion(queryClient, id);
      inBackground(
        queryClient.invalidateQueries({
          queryKey: botLifecycleKeys.attention,
        }),
        queryClient.invalidateQueries({ queryKey: approvalsKey }),
      );
    },
  });

/** The inbox without one question, once the server has answered or put it down. */
const withoutQuestion = (queryClient: QueryClient, id: string) =>
  queryClient.setQueryData<ApprovalQueueData>(
    approvalKeys.queue,
    (inbox) =>
      inbox && {
        ...inbox,
        questions: inbox.questions.filter((question) => question.id !== id),
      },
  );

/**
 * Put a question down unanswered. It leaves the inbox when the server has put it down, and what it
 * moves is read again behind the screen: the inbox that held it, the badge that counted it, and the
 * tasks, since a task waiting on it moves on too.
 */
export const dismissPersonQuestionMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: ({ id }: { id: string }) => dismissPersonQuestion(id),
    onSuccess: (_answer, { id }) => {
      withoutQuestion(queryClient, id);
      inBackground(
        queryClient.invalidateQueries({ queryKey: approvalsKey }),
        queryClient.invalidateQueries({ queryKey: botLifecycleKeys.attention }),
        queryClient.invalidateQueries({ queryKey: taskKeys.all }),
      );
    },
  });

/** What a person set for one app action, for every one of their Bots. */
export type ToolLevel = ToolPermissionLevel;
/** An app action's level by its ref (`app/action`). An action not in it is `needs_approval`. */
export type ToolLevels = Readonly<Record<string, ToolLevel>>;
const TOOL_LEVELS: readonly ToolLevel[] = [
  "always_allow",
  "needs_approval",
  "always_ask",
  "blocked",
];
/** A level as the server answers it: one this app doesn't know is `needs_approval`, as the spec says. */
export const toolLevelOf = (level: string | undefined): ToolLevel =>
  TOOL_LEVELS.find((known) => known === level) ?? "needs_approval";

/**
 * The person's tool permissions, kept apart from `["approvals"]`: they change only when the person
 * changes one, never when a Bot asks something.
 */
export const toolPermissionKeys = {
  all: ["tool-permissions"] as const,
};

/**
 * Every app action the person set to anything but needs approval, by its ref. Few, since the
 * default is never stored, so every page is read. Read once and kept: only a change here changes it.
 */
export const toolPermissionsQueryOptions = () =>
  queryOptions({
    queryKey: toolPermissionKeys.all,
    queryFn: async ({ signal }): Promise<ToolLevels> => {
      const permissions = await everyPage<ToolPermission>(async (cursor) => {
        const answer = await listToolPermissions(
          organizationId(),
          ME,
          page(cursor),
          { signal, fallback: "Your tool permissions could not be loaded." },
        );
        return {
          items: answer.toolPermissions,
          nextCursor: answer.nextCursor,
        };
      });
      return Object.fromEntries(
        permissions.map((permission) => [
          permission.toolRef,
          toolLevelOf(permission.level),
        ]),
      );
    },
    staleTime: Number.POSITIVE_INFINITY,
  });

/** One app action's level, named the way the app's page lists it. */
export type ToolLevelChange = {
  appId: string;
  toolName: string;
  level: ToolLevel;
};
const refOf = ({
  appId,
  toolName,
}: Pick<ToolLevelChange, "appId" | "toolName">) => `${appId}/${toolName}`;
const withLevel = (levels: ToolLevels, change: ToolLevelChange): ToolLevels => {
  const { [refOf(change)]: _was, ...rest } = levels;
  return change.level === "needs_approval"
    ? rest
    : { ...rest, [refOf(change)]: change.level };
};

/**
 * Set what one app action does for every one of the person's Bots. The select shows the new level
 * at once and goes back with the server's reason when it refuses (`optimistically`).
 */
export const setToolPermissionMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (change: ToolLevelChange) =>
      setToolPermission(
        organizationId(),
        ME,
        change.appId,
        change.toolName,
        { level: change.level },
        once(),
        { fallback: "Couldn't change what this action does. Try again." },
      ),
    ...optimistically<ToolLevelChange, ToolLevels>(queryClient, {
      mutationKey: [...toolPermissionKeys.all, "write"],
      queryKey: toolPermissionKeys.all,
      apply: withLevel,
    }),
  });

/**
 * What an admin set one app action to for everybody. `members_choose` (the default, never stored)
 * leaves each person's own level to decide; Always ask and Blocked hold whatever a person set, unless
 * their own is stricter. As Claude's connectors on Team and Enterprise plans, where an Owner limits
 * the choices and can set Always ask or Blocked for the whole organization.
 */
export type TeamToolLevel = OrganizationToolPermissionLevel;
export type TeamToolLevels = Readonly<Record<string, TeamToolLevel>>;
const TEAM_TOOL_LEVELS: readonly TeamToolLevel[] = [
  "members_choose",
  "always_ask",
  "blocked",
];
/** A level as the server answers it: one this app doesn't know is `members_choose`, as the spec says. */
export const teamToolLevelOf = (level: string | undefined): TeamToolLevel =>
  TEAM_TOOL_LEVELS.find((known) => known === level) ?? "members_choose";

export const teamToolPermissionKeys = {
  all: ["organization-tool-permissions"] as const,
};

/** Every app action an admin set for everybody, by its ref. Few, so every page is read. */
export const teamToolPermissionsQueryOptions = () =>
  queryOptions({
    queryKey: teamToolPermissionKeys.all,
    queryFn: async ({ signal }): Promise<TeamToolLevels> => {
      const permissions = await everyPage<OrganizationToolPermission>(
        async (cursor) => {
          const answer = await listOrganizationToolPermissions(
            organizationId(),
            page(cursor),
            {
              signal,
              fallback:
                "What your admin set for connector actions could not be loaded.",
            },
          );
          return {
            items: answer.toolPermissions,
            nextCursor: answer.nextCursor,
          };
        },
      );
      return Object.fromEntries(
        permissions.map((permission) => [
          permission.toolRef,
          teamToolLevelOf(permission.level),
        ]),
      );
    },
    staleTime: 60_000,
  });

export type TeamToolLevelChange = {
  appId: string;
  toolName: string;
  level: TeamToolLevel;
};
const withTeamLevel = (
  levels: TeamToolLevels,
  change: TeamToolLevelChange,
): TeamToolLevels => {
  const { [refOf(change)]: _was, ...rest } = levels;
  return change.level === "members_choose"
    ? rest
    : { ...rest, [refOf(change)]: change.level };
};

/** An admin sets one app action for everybody. Shown at once; back with the server's reason if refused. */
export const setTeamToolPermissionMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: (change: TeamToolLevelChange) =>
      setOrganizationToolPermission(
        organizationId(),
        change.appId,
        change.toolName,
        { level: change.level },
        once(),
        { fallback: "Couldn't change what this action does. Try again." },
      ),
    ...optimistically<TeamToolLevelChange, TeamToolLevels>(queryClient, {
      mutationKey: [...teamToolPermissionKeys.all, "write"],
      queryKey: teamToolPermissionKeys.all,
      apply: withTeamLevel,
    }),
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
