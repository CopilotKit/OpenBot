import {
  mutationOptions,
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  createSubthread,
  handBackConversation,
  openMainConversation,
  takeOverConversation,
} from "@/lib/api/generated/conversations/conversations";
import type {
  ConversationDriverChange,
  CreateSubthreadRequestRun,
  FirstRunStart,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import {
  type AgentChannel,
  channelKeys,
  channelOf,
  channelQueryOptions,
} from "@/lib/channels/queries";
import { refreshConversations } from "@/lib/channels/roster-head";
import { ClientError } from "@/lib/client";
import { groupKeys } from "@/lib/groups";
import { inBackground } from "@/lib/in-background";
import type { ConversationModelInput } from "@/lib/models/queries";
import { organizationSignal } from "@/lib/organizations/current";
import { taskKeys } from "@/lib/tasks/queries";
import { HAND_BACK_NOTE_MAX } from "./driver";
import { mainChatKeys } from "./queries";

/** A key for one write, so a retry of it is recognised as the same write. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/**
 * Open the person's main chat with a Bot: the same conversation from every app, tab and device,
 * started the first time. The conversation is kept as its detail, so its screen opens without asking
 * again.
 */
export function openMainChatMutationOptions(queryClient: QueryClient) {
  const visit = organizationSignal();
  return mutationOptions({
    mutationFn: async (botId: string): Promise<AgentChannel> =>
      (await openMainChatNow(queryClient, botId, visit)).channel,
  });
}

/**
 * The same as {@link openMainChatMutationOptions}, as a plain step of a larger write (Home's send), and
 * saying whether the main chat was started just now: one with nothing said in it yet.
 */
export async function openMainChatNow(
  queryClient: QueryClient,
  botId: string,
  signal = organizationSignal(),
): Promise<{ channel: AgentChannel; created: boolean }> {
  signal.throwIfAborted();
  const { conversation, created } = await openMainConversation(
    organizationId(),
    botId,
    once(),
    { signal, fallback: "Couldn't open your chat with this Bot." },
  );
  // The query client hashes writes by the organization active NOW, including on a trip back.
  signal.throwIfAborted();
  const channel = channelOf(conversation);
  queryClient.setQueryData(channelKeys.detail(channel.id), channel);
  queryClient.setQueryData(mainChatKeys.main(botId), channel.id);
  // A main chat started just now is new to the roster.
  if (created) inBackground(refreshConversations(queryClient));
  return { channel, created };
}

/**
 * Start a subthread from a main chat, with its Bot and any other Bots tagged in the message that
 * starts it. The person drives it. It is listed under its main chat, not in the conversation list.
 */
export function createSubthreadMutationOptions(
  queryClient: QueryClient,
  signal = organizationSignal(),
) {
  return mutationOptions({
    mutationFn: async ({
      mainId,
      botIds,
      title,
      key,
      run,
      model,
    }: {
      mainId: string;
      /** Bots besides the main chat's own, tagged in the first message. */
      botIds?: readonly string[];
      title?: string;
      /**
       * The write's own key, where a try again must find the subthread the first try started (a
       * draft's first send, `sendNewSubthread`); else one for this press.
       */
      key?: string;
      /** Its first run, started by the server as it makes it (`lib/copilot/first-run-send.ts`). */
      run?: CreateSubthreadRequestRun;
      /** The pick made in the draft, saved by the server before `run`. */
      model?: ConversationModelInput;
    }): Promise<AgentChannel & { firstRun?: FirstRunStart }> => {
      signal.throwIfAborted();
      const made = await createSubthread(
        organizationId(),
        mainId,
        key ? { "Idempotency-Key": key } : once(),
        {
          ...(botIds?.length ? { botIds: [...botIds] } : {}),
          ...(title ? { title } : {}),
          ...(run ? { run } : {}),
          ...(model ? { model } : {}),
        },
        { signal, fallback: "Couldn't start a subthread." },
      );
      signal.throwIfAborted();
      const channel = channelOf(made.conversation);
      return made.run ? { ...channel, firstRun: made.run } : channel;
    },
    onSuccess: ({ firstRun: _heldForItsScreen, ...channel }, { mainId }) => {
      if (signal.aborted) return;
      queryClient.setQueryData(channelKeys.detail(channel.id), channel);
      inBackground(
        queryClient.invalidateQueries({
          queryKey: mainChatKeys.subthreads(mainId),
        }),
      );
      /*
       * Every list it belongs in, as a conversation made anywhere else is: the Bot's list beside the
       * chat (Subthreads) and the person's roster, so it is listed as soon as it opens.
       */
      inBackground(refreshConversations(queryClient));
    },
  });
}

/** The 409 codes a change of driver is refused with, as the API names them. */
export const DRIVER_REFUSALS = [
  "DRIVER_CHANGED",
  "NOT_A_SUBTHREAD",
  "NOT_TAKEN_OVER",
  "HAND_BACK_BLOCKED",
] as const;

/**
 * Who drives a subthread now, from the server's answer to take over or hand back, kept on the
 * conversation's detail so the message box locks or unlocks at once.
 */
function applyDriverChange(
  queryClient: QueryClient,
  change: ConversationDriverChange,
) {
  queryClient.setQueryData<AgentChannel>(
    channelKeys.detail(change.conversationId),
    (held) =>
      held && {
        ...held,
        driver: change.driver,
        // In a shared conversation, the member who drives it now.
        ...(change.driverPersonId !== undefined
          ? { driverPersonId: change.driverPersonId }
          : {}),
        tookOver: change.tookOver,
        run: change.run,
      },
  );
  inBackground(
    queryClient.invalidateQueries({ queryKey: mainChatKeys.subthreadLists() }),
  );
  // Home's and each Bot's list of subthreads, and the counts of their filter: it changed choice.
  inBackground(
    queryClient.invalidateQueries({ queryKey: channelKeys.subthreadLists() }),
  );
  /*
   * WHAT THE PERSON DID SHOWS AT ONCE, WITHOUT THE LIVE CONNECTION: the server writes "You took over
   * this conversation" (or handed it back) into the transcript, and the transcript and its people are
   * read with the group. The person who pressed it saw their own line only after a reload when the
   * live connection was slow or down, as every other write in a shared conversation reads the group
   * again after it lands.
   */
  inBackground(
    queryClient.invalidateQueries({
      queryKey: groupKeys.detail(change.conversationId),
    }),
  );
  /*
   * AND THE WORK READS AS IT IS NOW. A take over stops the Bot's turn there, so its task no longer
   * works: on staging the subthread's work still read "Working" after Take over, from the task this
   * tab last read. Read again, it says stopped by you; a hand back reads it working again.
   */
  inBackground(queryClient.invalidateQueries({ queryKey: taskKeys.all }));
}

/**
 * A refused change of driver reads the subthread again: somebody else (another tab, another device,
 * the Bot finishing) moved it on, and the bar must show who drives it now, not what this tab last read.
 */
function rereadOnRefusal(
  queryClient: QueryClient,
  conversationId: string,
  error: unknown,
) {
  if (error instanceof ClientError && error.status === 409)
    inBackground(
      queryClient.invalidateQueries({
        queryKey: channelKeys.detail(conversationId),
      }),
    );
}

/**
 * Take a subthread over from its Bot, naming the run this tab last read so an older read can't win.
 * The Bot's turn there stops, keeping what it already did. Nothing it asked is answered by this: an
 * approval or a question stays open on its own card.
 */
export function takeOverMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      conversationId,
      expectedRun,
      shared = false,
    }: {
      conversationId: string;
      expectedRun: number;
      /** A shared conversation, taken over from the person driving it. */
      shared?: boolean;
    }) =>
      takeOverConversation(
        organizationId(),
        conversationId,
        { expectedRun },
        once(),
        {
          fallback: shared
            ? "Couldn't take over this conversation."
            : "Couldn't take over this subthread.",
        },
      ),
    onSuccess: (change) => applyDriverChange(queryClient, change),
    onError: (error, { conversationId }) =>
      rereadOnRefusal(queryClient, conversationId, error),
  });
}

/**
 * Hand a subthread the person took over back to its Bot, with what it should do next when they say.
 * The Bot reports back in the main chat. Refused while a message the person sent there still waits
 * for the Bot's next step (HAND_BACK_BLOCKED); the app also holds it during a call.
 */
export function handBackMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      conversationId,
      expectedRun,
      note,
    }: {
      conversationId: string;
      expectedRun: number;
      note?: string;
    }) => {
      const said = note?.trim().slice(0, HAND_BACK_NOTE_MAX);
      return handBackConversation(
        organizationId(),
        conversationId,
        { expectedRun, ...(said ? { note: said } : {}) },
        once(),
        { fallback: "Couldn't hand this subthread back." },
      );
    },
    onSuccess: (change) => applyDriverChange(queryClient, change),
    onError: (error, { conversationId }) =>
      rereadOnRefusal(queryClient, conversationId, error),
  });
}

/**
 * Open the person's main chat with a Bot, from wherever a Bot is opened (the sidebar's Bots, a Bot's
 * profile): the server's one main chat, on the conversation screen, which heads it "Chat with {Bot}".
 *
 * A PRESS NEVER THROWS. Every place presses it without waiting (`void open(id)`), so a refusal that
 * escaped was an uncaught error on the page: in real use a member of somebody else's
 * group got "Couldn't find that Bot." that way. A refusal stays on the page instead, as `error`, and
 * the page stays where it was. It answers whether the chat opened, for a caller that goes elsewhere
 * when it didn't.
 */
export function useOpenMainChat() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const mutation = useMutation(openMainChatMutationOptions(queryClient));
  return {
    open: async (botId: string): Promise<boolean> => {
      const visit = organizationSignal();
      const channel = await mutation.mutateAsync(botId).catch(() => null);
      if (!channel || visit.aborted) return false;
      await navigate({
        params: { channelId: channel.id },
        to: "/channel/$channelId",
      });
      return true;
    },
    pending: mutation.isPending,
    error: mutation.error,
  };
}

/**
 * Take over a subthread, or a shared conversation from the person driving it: one hook for every
 * place that offers it, the locked message box, the dock's job menu and a shared conversation's
 * driving line alike. It names the run as this tab last read it.
 */
export function useTakeOver(conversationId: string) {
  const queryClient = useQueryClient();
  const channel = useQuery(channelQueryOptions(conversationId));
  const mutation = useMutation(takeOverMutationOptions(queryClient));
  return {
    takeOver: () =>
      mutation.mutateAsync({
        conversationId,
        expectedRun: channel.data?.run ?? 0,
        shared: channel.data?.shared === true,
      }),
    pending: mutation.isPending,
    error: mutation.error,
    /** Ready once the subthread's run has been read. */
    ready: channel.data !== undefined,
  };
}

/**
 * Take over the subthread a piece of work runs in, named when it is pressed: the dock's Take over, in a
 * main chat that lists its subthreads' requests. It names the subthread's run as last read, reading it
 * first if this tab hasn't, then opens the subthread, where the person now drives.
 */
export function useTakeOverWork() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const mutation = useMutation(takeOverMutationOptions(queryClient));
  return {
    takeOver: async (conversationId: string) => {
      const channel = await queryClient.ensureQueryData(
        channelQueryOptions(conversationId),
      );
      await mutation.mutateAsync({
        conversationId,
        expectedRun: channel.run ?? 0,
      });
      await navigate({
        params: { channelId: conversationId },
        to: "/channel/$channelId",
      });
    },
    pending: mutation.isPending,
    error: mutation.error,
  };
}

/** Hand a subthread back to its Bot, naming the run this tab last read. */
export function useHandBack(conversationId: string) {
  const queryClient = useQueryClient();
  const channel = useQuery(channelQueryOptions(conversationId));
  const mutation = useMutation(handBackMutationOptions(queryClient));
  return {
    handBack: (note?: string) =>
      mutation.mutateAsync({
        conversationId,
        expectedRun: channel.data?.run ?? 0,
        ...(note ? { note } : {}),
      }),
    pending: mutation.isPending,
    error: mutation.error,
    reset: mutation.reset,
  };
}
