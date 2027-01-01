import { readAt } from "@openbot/shared/unread";
import {
  type InfiniteData,
  mutationOptions,
  type QueryClient,
} from "@tanstack/react-query";
import { agentKeys } from "@/lib/agents/queries";
import {
  carryOnConversation,
  createConversation,
  deleteConversation,
  markConversationRead,
  recordConversationActivity,
  signalConversationBusy,
  updateConversation,
} from "@/lib/api/generated/conversations/conversations";
import type {
  CreateConversationRequestRun,
  FirstRunStart,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { drawnCardsHeaders } from "@/lib/copilot/drawn-cards";
import { forgetKeptConversation } from "@/lib/copilot/kept-transcripts";
import { inBackground } from "@/lib/in-background";
import { modelKeys } from "@/lib/models/queries";
import { organizationSignal } from "@/lib/organizations/current";
import { settingsKeys } from "@/lib/settings/queries";
import { noteBusyHere } from "./held-busy";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
  channelOf,
} from "./queries";
import { refreshConversations, refreshRoster } from "./roster-head";
import { noteUnreadChange, rowUnread } from "./unread";

/** A key for one write, so a retry of it is recognised as the same write. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/** Every place a conversation's row is listed: the roster, its searches and the Bots panel's lists. */
const ROW_LISTS = [
  channelKeys.list(),
  channelKeys.searches(),
  channelKeys.byBots(),
  channelKeys.subthreadLists(),
] as const;

/**
 * One conversation's row changed (or, with `null`, taken away) in every list that holds it, so the
 * screen a write leaves on shows it at once. The refetch that follows (`inBackground`) corrects
 * whatever else the server decided.
 */
export function patchRows(
  queryClient: QueryClient,
  channelId: string,
  change: Partial<ChannelSummary> | null,
) {
  const patch = (data: InfiniteData<ChannelPage> | undefined) =>
    data && {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        channels:
          change === null
            ? page.channels.filter((row) => row.id !== channelId)
            : page.channels.map((row) =>
                row.id === channelId ? { ...row, ...change } : row,
              ),
      })),
    };
  const before = rowUnread(queryClient, channelId);
  for (const queryKey of ROW_LISTS)
    queryClient.setQueriesData<InfiniteData<ChannelPage>>({ queryKey }, patch);
  // A deleted unread conversation is one fewer for each of its Bots (`lib/channels/unread.ts`).
  if (before !== null) noteUnreadChange(queryClient, channelId, before);
}

/**
 * Start a new channel with one or more coworkers.
 *
 * Deliberately not idempotent: every call creates a channel with its own thread.
 */
export function createChannelMutationOptions(
  queryClient: QueryClient,
  signal = organizationSignal(),
) {
  return mutationOptions({
    mutationFn: async (
      variables:
        | string[]
        | {
            agentIds: string[];
            run?: CreateConversationRequestRun;
            /**
             * The write's own key, where a try again must get the conversation the first try made
             * (a first message's, `startTry`); else one for this press.
             */
            key?: string;
          },
    ): Promise<AgentChannel & { firstRun?: FirstRunStart }> => {
      // With its first run, when the start flow built one to go with it (`lib/copilot/first-run.ts`).
      const { agentIds, run, key } = Array.isArray(variables)
        ? { agentIds: variables, run: undefined, key: undefined }
        : variables;
      signal.throwIfAborted();
      const made = await createConversation(
        organizationId(),
        { botIds: agentIds, ...(run ? { run } : {}) },
        key ? { "Idempotency-Key": key } : once(),
        { signal, fallback: "Couldn't start a conversation." },
      );
      signal.throwIfAborted();
      const channel = channelOf(made.conversation);
      return made.run ? { ...channel, firstRun: made.run } : channel;
    },
    // The conversation as the server made it, so its screen opens on it without asking again.
    onSuccess: ({ firstRun: _heldForItsScreen, ...channel }) => {
      if (signal.aborted) return;
      queryClient.setQueryData(channelKeys.detail(channel.id), channel);
      inBackground(
        // The new conversation is at the top: the roster's first page is read, not every page.
        refreshConversations(queryClient),
        // Creating the first starter-Bot conversation claims this person's tour on the server.
        queryClient.invalidateQueries({
          queryKey: [...settingsKeys.all, "preferences"],
        }),
      );
    },
  });
}

/**
 * Report the last thing said in a channel.
 *
 * The client that ran the agent already has the message before platform replay can return it; the
 * runtime exposes no run-completion hook and its run endpoint returns before the reply exists.
 *
 * Fire-and-forget on purpose: a failed preview update is a stale roster line, not a lost message.
 */
export function recordChannelActivityMutationOptions() {
  return mutationOptions({
    mutationFn: async (variables: {
      channelId: string;
      text: string;
      agentId: string | null;
      at: string;
      /**
       * The message said, by the id the conversation's messages name it, so a search that finds these
       * words opens the conversation there. Sent only where the server says
       * conversationActivityMessageId: an older one refuses a body with it.
       */
      messageId?: string;
    }) => {
      /* Still fire-and-forget: `tryClient` does not throw, and the result is not read. */
      // Best effort: the list catches up on its next read if this one is lost.
      await recordConversationActivity(
        organizationId(),
        variables.channelId,
        {
          botId: variables.agentId,
          at: variables.at,
          text: variables.text,
          ...(variables.messageId ? { messageId: variables.messageId } : {}),
        },
        once(),
      ).catch(() => undefined);
    },
  });
}

/**
 * Have the server carry the conversation's Bot on, now the apps its cards asked for are ready, with
 * nothing sent in the person's name (`Resume` in copilot/carry-on-group.ts). True when it started
 * the Bot's turn, false when those cards were carried on already. Throws where the server can't: one
 * released before carryOnConversation, which the caller answers with its message, as before.
 *
 * A plain function, not a mutation handle, as `setChannelBusy` is: a card that carries on by itself
 * does so from the conversation's set of cards, not from a press on a screen. The conversation is
 * read again once it has, so it reads as working without waiting for the server to say so.
 */
export async function carryOnInConversation(
  queryClient: QueryClient,
  variables: {
    channelId: string;
    botId: string;
    apps: string[];
    toolCallIds: string[];
  },
): Promise<boolean> {
  const { channelId, ...request } = variables;
  const { started } = await carryOnConversation(
    organizationId(),
    channelId,
    request,
    once(),
    {
      fallback: "Couldn't carry the Bot on.",
      // The cards this app draws, for the turn the server starts (lib/copilot/drawn-cards.ts).
      headers: drawnCardsHeaders(queryClient),
    },
  );
  inBackground(
    queryClient.invalidateQueries({ queryKey: channelKeys.detail(channelId) }),
  );
  return started;
}

/**
 * Tell the roster this channel is (or is no longer) running a turn.
 *
 * Fire-and-forget, like recorded activity: a working indicator that fails to appear or to clear is
 * worth nothing next to the run itself, and a person is never shown an error for it. The server
 * broadcasts it to the channel's members, so the row shows a working dot even on a tab that has
 * navigated elsewhere.
 *
 * A plain function, not a mutation handle: the turn it reports on outlives the screen that started
 * it, and `mutate` on an unmounted component is a no-op.
 */
export async function setChannelBusy(variables: {
  channelId: string;
  busy: boolean;
}) {
  // Held here too, so a read of the roster while this tab's turn runs keeps its row lit.
  noteBusyHere(variables.channelId, variables.busy);
  // Best effort: a lost signal is corrected by the next one.
  await signalConversationBusy(
    organizationId(),
    variables.channelId,
    { busy: variables.busy },
    once(),
  ).catch(() => undefined);
}

/** Pin or unpin a channel for this member. A marker, not a reorder, so no optimistic sort. */
export function setChannelPinnedMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { channelId: string; pinned: boolean }) => {
      await updateConversation(
        organizationId(),
        variables.channelId,
        { pinned: variables.pinned },
        once(),
        { fallback: "Couldn't pin this conversation." },
      );
    },
    onSuccess: (_done, { channelId, pinned }) => {
      patchRows(queryClient, channelId, { pinned });
      // A pin moves it to the first page, which is read again; the pages under it lose it then.
      inBackground(refreshConversations(queryClient));
    },
  });
}

/**
 * Archive a conversation, or bring it back (the new design's Archive, and its Undo). The person's
 * own: it leaves their sidebar and nobody else's, stops no work and answers nothing. Sent only where
 * getDeployment says `personalOrder`. The row shows its new state at once and goes back if refused.
 */
export function setChannelArchivedMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { channelId: string; archived: boolean }) =>
      updateConversation(
        organizationId(),
        variables.channelId,
        { archived: variables.archived },
        once(),
        {
          fallback: variables.archived
            ? "Couldn't archive this subthread."
            : "Couldn't bring this subthread back.",
        },
      ),
    onMutate: ({ channelId, archived }) => {
      patchRows(queryClient, channelId, {
        archivedAt: archived ? new Date().toISOString() : null,
      });
    },
    onError: (_error, { channelId, archived }) => {
      patchRows(queryClient, channelId, {
        archivedAt: archived ? null : new Date().toISOString(),
      });
    },
    onSuccess: () => {
      inBackground(refreshConversations(queryClient));
    },
  });
}

/**
 * Name a conversation, or clear its name with an empty one so it goes back to its summary.
 *
 * Only the person who started it may; the server refuses anybody else, and the roster's `canRename`
 * is that same answer read ahead of time. The name is the conversation's, for every member.
 */
export function renameChannelMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { channelId: string; title: string }) => {
      await updateConversation(
        organizationId(),
        variables.channelId,
        { title: variables.title.trim() || null },
        once(),
        { fallback: "Couldn't rename this conversation." },
      );
    },
    onSuccess: (_done, { channelId, title }) => {
      const name = title.trim();
      /*
       * A name given is what the row says from now on. A name cleared goes back to words only the
       * server has, so that one waits for them rather than drawing the old name again. The rows are
       * patched before the refetch starts: a write to a read after it is marked to be read again
       * takes that mark away.
       */
      if (name !== "") {
        patchRows(queryClient, channelId, { summary: name });
        // The open conversation is headed by its title too (`subthreadTitle`).
        queryClient.setQueryData<AgentChannel>(
          channelKeys.detail(channelId),
          (held) => held && { ...held, summary: name },
        );
      }
      const refresh = Promise.all([
        queryClient.invalidateQueries({
          queryKey: channelKeys.detail(channelId),
        }),
        // The first page; a row further down takes its name from the socket's word of it.
        refreshRoster(queryClient),
        // A search found it by its old name, or would find it by its new one.
        queryClient.invalidateQueries({ queryKey: channelKeys.searches() }),
        queryClient.invalidateQueries({ queryKey: channelKeys.byBots() }),
      ]);
      if (name === "") return refresh;
      inBackground(refresh);
    },
  });
}

/**
 * Carry a conversation on with another Bot, which only the person who started it may.
 *
 * The server gives everything said so far to the new Bot as its own history and moves the
 * conversation onto that Bot's thread, so the answer names a new thread. The conversation's screen
 * reads it from the cache at once and starts over on the new Bot and thread, with the whole
 * conversation in it. The lists show the Bot and the name it now has. `key` is the press's: the same
 * change pressed again carries it, and is answered as the first was, never carried twice.
 */
export function changeChannelBotMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      channelId: string;
      botId: string;
      key: string;
    }) =>
      updateConversation(
        organizationId(),
        variables.channelId,
        { botId: variables.botId },
        { "Idempotency-Key": variables.key },
        { fallback: "Couldn't change this conversation's Bot." },
      ),
    onSuccess: (changed, { channelId }) => {
      const { botIds, name, threadId } = changed;
      if (botIds && threadId) {
        queryClient.setQueryData<AgentChannel>(
          channelKeys.detail(channelId),
          (channel) =>
            channel && {
              ...channel,
              agentIds: botIds,
              threadId,
              ...(name === undefined ? {} : { name }),
            },
        );
        patchRows(queryClient, channelId, {
          agentIds: botIds,
          threadId,
          ...(name === undefined ? {} : { name }),
        });
      }
      inBackground(
        queryClient.invalidateQueries({
          queryKey: channelKeys.detail(channelId),
        }),
        refreshRoster(queryClient),
        queryClient.invalidateQueries({ queryKey: channelKeys.searches() }),
        queryClient.invalidateQueries({ queryKey: channelKeys.byBots() }),
        /*
         * The new Bot's default is the conversation's now (the server keeps it with the Bot), so
         * the picker reads it again rather than go on showing the old Bot's default, keyed as it is by
         * the conversation, which a change of Bot keeps.
         */
        queryClient.invalidateQueries({
          queryKey: modelKeys.conversation(channelId),
        }),
      );
    },
  });
}

/**
 * A mark of a conversation read: its id alone, or with the newest message on screen when that is
 * known.
 */
export type MarkRead =
  | string
  | { channelId: string; messageId?: string | undefined };

function markOf(read: MarkRead): { channelId: string; messageId?: string } {
  if (typeof read === "string") return { channelId: read };
  return read.messageId === undefined
    ? { channelId: read.channelId }
    : { channelId: read.channelId, messageId: read.messageId };
}

/**
 * Stamp a channel read for this member, patching the cache before the wire answers.
 *
 * Patched in onMutate rather than refetched on success: the dot must clear the instant the channel
 * opens, not a round-trip later. No rollback on failure and no roster invalidation — a mark-read
 * that did not land is a dot that returns on the next refetch, which is the truth reasserting
 * itself, and a roster refetch here would race the socket's own patches for nothing. Each of its
 * Bots' unread counts (a Bot's row, the Bots entry) is taken down with the row in the same tick
 * (`lib/channels/unread.ts`), and once the mark lands the server's count is asked for again rather
 * than left as patched until its next poll: behind the screen, since the mark is done when the
 * server has it and nothing waits on that count.
 */
export function markChannelReadMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    /*
     * `messageId`: the newest message the person has on screen, when the transcript has said
     * (`readThrough`), so the list can say where they left off (`lastReadMessageId`). A server from
     * before it reads the body as nothing, as it did every mark before.
     */
    mutationFn: async (read: MarkRead) => {
      const { channelId, messageId } = markOf(read);
      await markConversationRead(
        organizationId(),
        channelId,
        once(),
        // No body at all when no message is named, as every mark was before.
        messageId === undefined ? undefined : { messageId },
        { fallback: "Couldn't mark this conversation as read." },
      );
    },
    onSuccess: () =>
      inBackground(
        queryClient.invalidateQueries({ queryKey: botLifecycleKeys.attention }),
      ),
    onMutate: (read) => {
      const { channelId, messageId } = markOf(read);
      // Its Bots' unread counts move with the row, in the same tick (`noteUnreadChange`).
      const before = rowUnread(queryClient, channelId);
      const now = new Date().toISOString();
      const markRead = (data: InfiniteData<ChannelPage> | undefined) =>
        data && {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            channels: page.channels.map((row) =>
              row.id === channelId
                ? {
                    ...row,
                    /*
                     * The later of now and the row's own lastMessageAt (`shared/unread.ts`, as
                     * the server and the phone write it): lastMessageAt comes from another clock,
                     * and a marker stamped "now" by a clock running behind it would leave the row
                     * still reading as unseen — and the dot still lit.
                     */
                    lastReadAt: readAt(
                      { lastMessageAt: row.lastMessageAt ?? null },
                      now,
                    ),
                    // As the server writes it: the message this read names, or none.
                    lastReadMessageId: messageId ?? null,
                    // Read, so no mention is left waiting: a later plain message brings no
                    // old count back (`mentionsUnread`, shared/unread.ts).
                    ...(row.unreadMentions === undefined
                      ? {}
                      : { unreadMentions: 0 }),
                  }
                : row,
            ),
          })),
        };
      queryClient.setQueryData(channelKeys.list(), markRead);
      // The same row in any search that holds it, so the dot does not come back there either.
      queryClient.setQueriesData(
        { queryKey: channelKeys.searches() },
        markRead,
      );
      // And under each of its Bots in the Bots panel.
      queryClient.setQueriesData({ queryKey: channelKeys.byBots() }, markRead);
      // And each of its Bots, in the Bots panel and the Bots entry, at once rather than a read later.
      if (before !== null) noteUnreadChange(queryClient, channelId, before);
    },
  });
}

/**
 * Delete a conversation from the person's list. The server keeps the transcript; the roster forgets.
 * In one other people are in, it takes only the person out, unless `forEveryone`: its owner deletes
 * it for everyone in it (the server refuses anybody else, 403).
 */
export function deleteChannelMutationOptions(
  queryClient: QueryClient,
  discardFailedStart = false,
  forEveryone = false,
  signal = organizationSignal(),
) {
  return mutationOptions({
    mutationFn: async (channelId: string) => {
      signal.throwIfAborted();
      const params = {
        ...(discardFailedStart ? { discardFailedStart: true } : {}),
        ...(forEveryone ? { forEveryone: true } : {}),
      };
      await deleteConversation(
        organizationId(),
        channelId,
        once(),
        Object.keys(params).length > 0 ? params : undefined,
        {
          signal,
          fallback: forEveryone
            ? "Couldn't delete this conversation for everyone."
            : "Couldn't delete this conversation.",
        },
      );
    },
    // The roster, its searches and the Bots panel's lists only. The open channel's detail query would refetch into the
    // fresh 404 and flash an error before the navigate-home lands; left alone, it keeps its cache
    // and the navigation happens with nothing to complain about. The Bots list too: its
    // `lastConversationAt` orders the Bots panel and may have been this conversation's.
    onSuccess: (_done, channelId) => {
      if (signal.aborted) return;
      patchRows(queryClient, channelId, null);
      // Nothing of it is drawn again from what was kept, here or on this device.
      forgetKeptConversation(channelId);
      inBackground(
        refreshRoster(queryClient),
        queryClient.invalidateQueries({ queryKey: channelKeys.searches() }),
        queryClient.invalidateQueries({ queryKey: channelKeys.byBots() }),
        queryClient.invalidateQueries({ queryKey: agentKeys.lists() }),
      );
    },
  });
}
