import { attachmentUrl as storedAttachmentUrl } from "@openbot/shared/attachments";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import {
  addConversationMember,
  createConversation,
  listConversationMembers,
  listConversationMessages,
  removeConversationMember,
  sendConversationMessage,
} from "@/lib/api/generated/conversations/conversations";
import type {
  ConversationMember,
  ConversationMessage,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import {
  type AgentChannel,
  channelKeys,
  channelOf,
} from "@/lib/channels/queries";
import type { SentFile } from "@/lib/computers/sent-file";
import { inBackground } from "@/lib/in-background";

/** A key for one write, so a retry of it is recognised as the same write. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/** The most the transcript shows: the newest lines, as the page always has. */
const TRANSCRIPT_LINES = 200;

/** Every page of a list, in order. A group's people and Bots are few; this reads them all. */
async function everyMember(channelId: string): Promise<ConversationMember[]> {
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
    ...(message.answeredBy === undefined
      ? {}
      : { answeredBy: message.answeredBy }),
    ...(message.consent === undefined ? {} : { consent: message.consent }),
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
  /** For an answer relayed from another Bot through `message_bot`: which Bot answered. */
  answeredBy?: string;
  /** A Team Bot asking the person whose turn it was to use their own account. */
  consent?: { botId: string; serverId: string };
  /** The files a Bot sent from its computer with this reply, each drawn as its card. */
  files?: SentFile[];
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
};

/**
 * The shared transcript. Bot turns run on the server with nobody's browser attached, so while a turn
 * is owed an answer the page reads it every second and a half, up to a deadline
 * ({@link streamingReply}), and stops once every Bot has spoken. Otherwise the conversation's own
 * events read it again (`useChannelEvents`).
 */
export function groupQueryOptions(channelId: string) {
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
      streamingReply(query.state.data) ? 1_500 : false,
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
 */
export function streamingReply(
  data: GroupConversation | undefined,
  now = Date.now(),
): boolean {
  return (
    (data?.messages.some(
      (message) =>
        (message.status === "running" || message.status === "queued") &&
        now - Date.parse(message.createdAt) < GROUP_STREAM_MS,
    ) ??
      false) ||
    awaitingFirstReply(data, now)
  );
}

/**
 * The last line is still a person's: the server has queued it but no Bot has started yet. Bounded,
 * so a turn the server gave up on before any Bot started does not poll for ever. The transcript
 * draws "Thinking" under that line for as long as this holds (`group-chat.tsx`).
 */
export function awaitingFirstReply(
  data: GroupConversation | undefined,
  now = Date.now(),
) {
  const last = data?.messages.at(-1);
  return (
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
    }) => {
      await sendConversationMessage(
        organizationId(),
        channelId,
        { id: input.id, text: input.text, botId: input.agentId },
        once(),
        { fallback: "Your message could not be sent to the group." },
      );
    },
    /*
     * THE MESSAGE IS IN THE TRANSCRIPT FROM THE MOMENT IT IS SENT, as Claude and ChatGPT draw a sent
     * message, and "Thinking" with it (`awaitingFirstReply`). It used to appear only once the server
     * had taken it and the transcript had been read again: two round trips after Send, with the box
     * already empty. Written here under the id the server stores it under, so the line read back
     * takes its place without a move (TanStack Query's optimistic update through the cache).
     */
    onMutate: async (input) => {
      const key = groupKeys.detail(channelId);
      await queryClient.cancelQueries({ queryKey: key });
      const before = queryClient.getQueryData<GroupConversation>(key);
      if (before)
        queryClient.setQueryData<GroupConversation>(key, {
          ...before,
          messages: [
            ...before.messages,
            {
              id: input.id,
              channelId,
              ownerUserId:
                queryClient.getQueryData<AuthenticatedUser>(
                  authKeys.currentUser(),
                )?.id ?? "",
              agentId: null,
              text: input.text,
              status: "completed",
              createdAt: new Date().toISOString(),
            },
          ],
        });
    },
    /*
     * Not sent: taken off again, and only it, so a read that landed meanwhile keeps what it brought.
     * Its words go back in the box, with why above it.
     */
    onError: (_error, input) => {
      queryClient.setQueryData<GroupConversation>(
        groupKeys.detail(channelId),
        (now) =>
          now && {
            ...now,
            messages: now.messages.filter((line) => line.id !== input.id),
          },
      );
    },
    // Read again behind the screen, which already shows the message (`in-background.ts`).
    onSettled: () => {
      inBackground(
        queryClient.invalidateQueries({
          queryKey: groupKeys.detail(channelId),
        }),
      );
    },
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
    /*
     * Not waited for. A returned invalidation holds the mutation until every conversation list is
     * read again (TanStack Query waits on what `onSuccess` returns), and the group's first message
     * was sent only after that: a round trip, or a long list's every page, between Send and the Bots
     * starting. The lists catch up beside the send.
     */
    onSuccess: (made) => {
      queryClient.setQueryData(channelKeys.detail(made.id), made);
      inBackground(
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      );
    },
  });
}

/** The writes that add a person to one group, and those that take one out, read by its list. */
export const groupMemberWriteKeys = {
  add: (channelId: string) => ["groups", channelId, "add"] as const,
  remove: (channelId: string) => ["groups", channelId, "remove"] as const,
};

/** A person being added, as the typeahead found them. */
export type GroupPersonToAdd = {
  userId: string;
  email: string;
  name: string | null;
};

/**
 * Add a person who has signed in here to a group this person is in.
 *
 * IN THE LIST FROM THE PRESS, AND SAID TO BE ON THE WAY until the server has added them: the row is
 * drawn at once (TanStack Query's optimistic update through the cache) and its line says "Adding…"
 * while the write is out (`groupMemberWriteKeys.add`), so nobody reads them as in the group before
 * the server says so. A refusal takes that row out again, and only it, and the dialog says why. The
 * group is read again behind the screen either way.
 */
export function addGroupMemberMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  const key = groupKeys.detail(channelId);
  return mutationOptions({
    mutationKey: groupMemberWriteKeys.add(channelId),
    mutationFn: async (person: GroupPersonToAdd) => {
      await addConversationMember(
        organizationId(),
        channelId,
        { email: person.email },
        once(),
        { fallback: "That person could not be added." },
      );
    },
    onMutate: async (person) => {
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<GroupConversation>(
        key,
        (now) =>
          now &&
          (now.people.some((one) => one.userId === person.userId)
            ? now
            : {
                ...now,
                people: [...now.people, { ...person, creator: false }],
              }),
      );
    },
    onError: (_error, person) => {
      queryClient.setQueryData<GroupConversation>(
        key,
        (now) =>
          now && {
            ...now,
            people: now.people.filter((one) => one.userId !== person.userId),
          },
      );
    },
    // Read again once the last add in flight is settled, so a read can't take a later one's row away.
    onSettled: () => {
      if (
        queryClient.isMutating({
          mutationKey: groupMemberWriteKeys.add(channelId),
        }) === 1
      )
        inBackground(queryClient.invalidateQueries({ queryKey: key }));
    },
  });
}

/**
 * Leave a group, or (its creator) take someone else out of it.
 *
 * STILL IN THE LIST UNTIL THE SERVER HAS TAKEN THEM OUT: until then they still read the whole
 * conversation, so their row stays, its button waiting (`groupMemberWriteKeys.remove`). They leave
 * the list on the server's answer, and the group and the conversation lists are read again behind
 * the screen. A refusal leaves the row as it was, and the dialog says why.
 */
export function removeGroupMemberMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  const key = groupKeys.detail(channelId);
  return mutationOptions({
    mutationKey: groupMemberWriteKeys.remove(channelId),
    mutationFn: async (userId: string) => {
      await removeConversationMember(
        organizationId(),
        channelId,
        userId,
        once(),
        { fallback: "That person could not be removed." },
      );
    },
    onSuccess: (_done, userId) => {
      queryClient.setQueryData<GroupConversation>(
        key,
        (now) =>
          now && {
            ...now,
            people: now.people.filter((one) => one.userId !== userId),
          },
      );
    },
    onSettled: () => {
      inBackground(
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      );
    },
  });
}
