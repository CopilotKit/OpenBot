import { attachmentUrl as storedAttachmentUrl } from "@openbot/shared/attachments";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import {
  addConversationBot,
  addConversationMember,
  createConversation,
  createConversationJoinToken,
  decideConversationApproval,
  listConversationMembers,
  listConversationMessages,
  listConversationWaits,
  removeConversationBot,
  removeConversationMember,
  respondToConversationQuestion,
  sendConversationMessage,
  stopConversationTurn,
} from "@/lib/api/generated/conversations/conversations";
import type {
  Approval,
  ConversationMember,
  ConversationMessage,
  Question,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import {
  type AgentChannel,
  channelKeys,
  channelOf,
} from "@/lib/channels/queries";
import { ClientError } from "@/lib/client";
import type { SentFile } from "@/lib/computers/sent-file";

/** A key for one write, so a retry of it is recognised as the same write. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/** The most the transcript shows: the newest lines, as the page always has. */
const TRANSCRIPT_LINES = 200;

/** Every page of a list, in order. A group's people and Bots are few; this reads them all. */
export async function everyMember(
  channelId: string,
): Promise<ConversationMember[]> {
  const members: ConversationMember[] = [];
  let cursor: string | undefined;
  do {
    const page = await listConversationMembers(
      organizationId(),
      channelId,
      { limit: 100, ...(cursor ? { cursor } : {}) },
      { fallback: "This group conversation could not be loaded." },
    );
    members.push(...page.members);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return members;
}

/** A line as the API answers it, in the names the transcript draws. */
function groupMessageOf(
  channelId: string,
  message: ConversationMessage,
): GroupMessage {
  return {
    id: message.id,
    channelId,
    ownerUserId: message.personId ?? "",
    agentId: message.botId,
    text: message.text,
    status: message.status,
    createdAt: message.createdAt ?? "",
    ...(message.reason === undefined ? {} : { reason: message.reason }),
    ...(message.declined ? { declined: true } : {}),
    ...(message.stoppedBy ? { stoppedBy: message.stoppedBy } : {}),
    ...(message.answeredBy === undefined
      ? {}
      : { answeredBy: message.answeredBy }),
    ...(message.consent === undefined ? {} : { consent: message.consent }),
    ...(message.runId ? { runId: message.runId } : {}),
    ...(message.steps?.length
      ? { steps: message.steps.map((step) => ({ name: step.name })) }
      : {}),
    ...(message.files?.length
      ? {
          files: message.files.map((file) => ({
            attachmentId: file.id,
            name: file.name,
            mimeType: file.mimeType,
            sizeBytes: file.sizeBytes,
            url: storedAttachmentUrl(file.id),
          })),
        }
      : {}),
  };
}

/** One line of a group conversation: a person's message (`agentId` null) or one Bot's reply. */
export type GroupMessage = {
  id: string;
  channelId: string;
  /** Who sent it, for a person's line; whose run it was, for a Bot's. */
  ownerUserId: string;
  agentId: string | null;
  text: string;
  /**
   * `queued`, `running`, `waiting`, `completed` or `failed`. The list can grow: a status this app
   * doesn't know draws the line as a plain reply.
   */
  status: string;
  createdAt: string;
  /** Why a waiting Bot is waiting, when it is, in words for the person reading. */
  reason?: string;
  /** A failed reply its person chose not to share: a choice, drawn as a notice and not an error. */
  declined?: true;
  /** On a stopped reply in a shared conversation: who stopped it. */
  stoppedBy?: string;
  /** For an answer relayed from another Bot through `message_bot`: which Bot answered. */
  answeredBy?: string;
  /** A Team Bot asking the person whose turn it was to use their own account. */
  consent?: { botId: string; serverId: string };
  /** The files a Bot sent from its computer with this reply, each drawn as its card. */
  files?: SentFile[];
  /** A shared conversation's Bot line once it has started: the run it is, to follow it live. */
  runId?: string;
  /** The tools a shared conversation's Bot line used, by name, in order. */
  steps?: { name: string }[];
};
export type GroupPerson = {
  userId: string;
  email: string;
  name: string | null;
  /** Made the group; the one who may take others out of it. */
  creator: boolean;
};
export type GroupBot = { id: string; name: string };
export type GroupConversation = {
  bots: GroupBot[];
  people: GroupPerson[];
  messages: GroupMessage[];
};

export const groupKeys = {
  detail: (channelId: string) => ["groups", channelId] as const,
  waits: (channelId: string) => ["groups", channelId, "waits"] as const,
};

/**
 * The shared transcript. Bot turns run on the server with nobody's browser attached, so while a turn
 * is owed an answer the page reads it every second and a half, up to a deadline
 * ({@link streamingReply}), and stops once every Bot has spoken. Otherwise the conversation's own
 * events read it again (`useChannelEvents`).
 */
export function groupQueryOptions(
  channelId: string,
  {
    shared = false,
    streamed,
  }: {
    shared?: boolean;
    /** The running lines followed live right now (useSharedTurnStreams): no refresh for those. */
    streamed?: () => ReadonlySet<string>;
  } = {},
) {
  return queryOptions({
    queryKey: groupKeys.detail(channelId),
    queryFn: async (): Promise<GroupConversation> => {
      const [members, newestFirst] = await Promise.all([
        everyMember(channelId),
        listConversationMessages(
          organizationId(),
          channelId,
          { limit: TRANSCRIPT_LINES },
          { fallback: "This group conversation could not be loaded." },
        ),
      ]);
      return {
        bots: members
          .filter((member) => member.kind === "bot")
          .map((member) => ({ id: member.id, name: member.name ?? "" })),
        people: members
          .filter((member) => member.kind === "person")
          .map((member) => ({
            userId: member.id,
            email: member.email ?? "",
            name: member.name,
            creator: member.creator ?? false,
          })),
        // The API answers newest first. The transcript reads oldest first.
        messages: newestFirst.messages
          .map((message) => groupMessageOf(channelId, message))
          .reverse(),
      };
    },
    refetchInterval: (query) =>
      streamingReply(query.state.data, Date.now(), shared, streamed?.())
        ? 1_500
        : false,
  });
}

/**
 * How long after a Bot's reply began its words are still read as they stream. The server ends a turn
 * it runs at five minutes; this allows twice that. A reply still running after it is one the server
 * gave up on, and reading it every second and a half for ever (as before) only cost requests.
 */
export const GROUP_STREAM_MS = 10 * 60_000;

/**
 * Whether a turn is owed an answer now, so the transcript is read again every second and a half: a
 * reply queued or running, begun within {@link GROUP_STREAM_MS}, or the person's last line not yet
 * answered (`awaitingFirstReply`, bounded the same way). A reply that says it is running past the
 * deadline is one the server gave up on; it used to be read for as long as it said so, for good.
 *
 * A running line in `streamed` is not one: its words reach the page as they come, from its run on the
 * gateway (useSharedTurnStreams), and its turn frame reads the transcript again when it ends.
 */
export function streamingReply(
  data: GroupConversation | undefined,
  now = Date.now(),
  shared = false,
  streamed: ReadonlySet<string> = new Set(),
): boolean {
  return (
    (data?.messages.some(
      (message) =>
        ((message.status === "running" && !streamed.has(message.id)) ||
          message.status === "queued") &&
        now - Date.parse(message.createdAt) < GROUP_STREAM_MS,
    ) ??
      false) ||
    awaitingFirstReply(data, now, shared)
  );
}

/**
 * The last line is still a person's: the server has queued it but no Bot has started yet. Bounded,
 * so a turn the server gave up on before any Bot started does not poll for ever. The transcript
 * draws "Thinking" under that line for as long as this holds (`group-chat.tsx`).
 *
 * Never in a shared conversation: a Bot answers there only when named, and its line is queued with
 * the message, so a person's line that is still the last one is one nobody was asked to answer.
 */
export function awaitingFirstReply(
  data: GroupConversation | undefined,
  now = Date.now(),
  shared = false,
) {
  const last = data?.messages.at(-1);
  return (
    !shared &&
    last !== undefined &&
    last.agentId === null &&
    now - Date.parse(last.createdAt) < GROUP_STREAM_MS
  );
}

export function sendGroupMessageMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (input: {
      id: string;
      text: string;
      agentId: string | null;
      /** In a shared conversation, every Bot the person named; sent in place of one botId. */
      agentIds?: string[];
    }) => {
      await sendConversationMessage(
        organizationId(),
        channelId,
        input.agentIds && input.agentIds.length > 0
          ? { id: input.id, text: input.text, botIds: input.agentIds }
          : { id: input.id, text: input.text, botId: input.agentId },
        once(),
        { fallback: "Your message could not be sent to the group." },
      );
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: groupKeys.detail(channelId) }),
  });
}

/** Start a group; the Bots answer in the order given. */
export function createGroupMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (agentIds: string[]): Promise<AgentChannel> => {
      const made = await createConversation(
        organizationId(),
        { botIds: agentIds, group: true },
        once(),
        { fallback: "The group could not be started." },
      );
      return channelOf(made.conversation);
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: channelKeys.all }),
  });
}

/** Add a person who has signed in here to a group this person is in. */
export function addGroupMemberMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (email: string) => {
      await addConversationMember(
        organizationId(),
        channelId,
        { email },
        once(),
        { fallback: "That person could not be added." },
      );
    },
    // So the list of people shows them straight away, and a group made shared opens as one.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: groupKeys.detail(channelId),
        }),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      ]),
  });
}

/** Leave a group, or (its creator) take someone else out of it. */
export function removeGroupMemberMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (userId: string) => {
      await removeConversationMember(
        organizationId(),
        channelId,
        userId,
        once(),
        { fallback: "That person could not be removed." },
      );
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: groupKeys.detail(channelId),
        }),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      ]),
  });
}

/** A shared conversation started with its Bots and its people, as the person's list holds it. */
export function createSharedConversationMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (input: {
      agentIds: string[];
      people: string[];
    }): Promise<AgentChannel> => {
      const made = await createConversation(
        organizationId(),
        { botIds: input.agentIds, shared: true, people: input.people },
        once(),
        { fallback: "The shared conversation could not be started." },
      );
      return channelOf(made.conversation);
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: channelKeys.all }),
  });
}

/** What a member needs to follow one Bot's running turn in a shared conversation on the gateway. */
export type SharedTurnJoin = {
  joinToken: string;
  clientUrl: string;
  topic: string;
};

/**
 * A join token for one Bot's thread in a shared conversation (createConversationJoinToken with
 * `botId`). Asked for afresh for every connection: a token opens one socket.
 */
export function joinSharedTurnMutationOptions(channelId: string) {
  return mutationOptions({
    mutationFn: async (botId: string): Promise<SharedTurnJoin> => {
      const joined = await createConversationJoinToken(
        organizationId(),
        channelId,
        once(),
        { botId },
        { fallback: "Couldn't follow this reply live." },
      );
      return {
        joinToken: joined.joinToken,
        clientUrl: joined.realtime.clientUrl,
        topic: joined.realtime.topic,
      };
    },
  });
}

/** Everything a write to a shared conversation changes: its transcript and what it waits for. */
const settleShared = (queryClient: QueryClient, channelId: string) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: groupKeys.detail(channelId) }),
    queryClient.invalidateQueries({ queryKey: groupKeys.waits(channelId) }),
  ]);

/**
 * Stop a Bot's turn, or cancel one still waiting for its Bot. A turn that has just ended is not an
 * error: the next read shows it finished.
 */
export function stopTurnMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (messageId: string): Promise<void> => {
      try {
        await stopConversationTurn(
          organizationId(),
          channelId,
          messageId,
          once(),
          { fallback: "That reply could not be stopped." },
        );
      } catch (error) {
        if (
          error instanceof ClientError &&
          error.code === "CONVERSATION_TURN_OVER"
        )
          return;
        throw error;
      }
    },
    onSettled: () => settleShared(queryClient, channelId),
  });
}

/** Add a Bot the person may use. Everyone in the conversation can ask it from then on. */
export function addGroupBotMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (botId: string) => {
      await addConversationBot(organizationId(), channelId, { botId }, once(), {
        fallback: "That Bot could not be added.",
      });
    },
    onSettled: () =>
      Promise.all([
        settleShared(queryClient, channelId),
        queryClient.invalidateQueries({
          queryKey: channelKeys.detail(channelId),
        }),
      ]),
  });
}

/** Take a Bot out: the person who started the conversation, or the Bot's owner. */
export function removeGroupBotMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (botId: string) => {
      await removeConversationBot(organizationId(), channelId, botId, once(), {
        fallback: "That Bot could not be taken out.",
      });
    },
    onSettled: () =>
      Promise.all([
        settleShared(queryClient, channelId),
        queryClient.invalidateQueries({
          queryKey: channelKeys.detail(channelId),
        }),
      ]),
  });
}

/** A question or an approval a shared conversation's Bot waits on, as anyone in it reads it. */
export type SharedWait = {
  kind: string;
  messageId: string | null;
  botId: string;
  askedFor: string;
  question?: Question;
  approval?: Approval;
};

/** What a shared conversation's Bots wait for, read again while its transcript is `live`. */
export function sharedWaitsQueryOptions(channelId: string, live = false) {
  return queryOptions({
    queryKey: groupKeys.waits(channelId),
    queryFn: async (): Promise<SharedWait[]> => {
      const page = await listConversationWaits(
        organizationId(),
        channelId,
        { limit: 100 },
        { fallback: "What this conversation waits for could not be loaded." },
      );
      return page.waits as SharedWait[];
    },
    refetchInterval: live ? 1_500 : false,
  });
}

/** Answer a Bot's question in a shared conversation, as anyone in it. */
export function respondSharedQuestionMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (input: { questionId: string; response: string }) => {
      await respondToConversationQuestion(
        organizationId(),
        channelId,
        input.questionId,
        { response: input.response },
        once(),
        { fallback: "Your answer could not be sent." },
      );
    },
    onSettled: () => settleShared(queryClient, channelId),
  });
}

/** Allow once, or refuse, what a Bot holds for approval in a shared conversation. */
export function decideSharedApprovalMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (input: {
      approvalId: string;
      decision: "allow" | "deny";
    }) => {
      await decideConversationApproval(
        organizationId(),
        channelId,
        input.approvalId,
        { decision: input.decision },
        once(),
        { fallback: "Your answer could not be sent." },
      );
    },
    onSettled: () => settleShared(queryClient, channelId),
  });
}
