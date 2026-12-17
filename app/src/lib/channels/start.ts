import type { Attachment } from "@copilotkit/react-core/v2";
import {
  MutationObserver,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { uploadHeldFiles } from "@/components/channels/composer/attachments";
import {
  followUpDraftKey,
  forgetSavedDraft,
  handDraftOn,
} from "@/components/channels/composer/saved-draft";
import { stashFirstMessage } from "@/components/channels/transcript-messages";
import { newConversationBot } from "@/lib/agents/default-agent";
import type { AgentProfile } from "@/lib/agents/queries";
import { factsFor } from "@/lib/copilot/bot-offer";
import {
  createGroupMutationOptions,
  createSharedConversationMutationOptions,
  groupQueryOptions,
  sendGroupMessageMutationOptions,
} from "@/lib/groups";
import { saveConversationModel } from "@/lib/models/mutations";
import type { ConversationModelInput } from "@/lib/models/queries";
import { newId } from "@/lib/new-id";
import type { FirstTaskRun } from "@/lib/onboarding/first-task";
import {
  createChannelMutationOptions,
  deleteChannelMutationOptions,
} from "./mutations";
import {
  pendingStartPath,
  settlePendingStart,
  startDraftKey,
} from "./pending-start";
import { channelKeys } from "./queries";
import { CoworkerRoutingRefusedError, routeMessage } from "./route";
import { noteStartedOpening } from "./started-openings";

/**
 * Start a channel with a coworker the person chose themselves, and say so first.
 *
 * A conversation that was routed has a `channel.routed` row saying where it went and why; one whose
 * coworker the person picked must have one too, or the trail reads as if the row failed to write.
 * The home composer told the server about an `@` choice; a coworker picked in the To: field of
 * `/channel/new` — the sidebar's +, a coworker's card, its profile — was never told to anybody. The
 * two screens now share this one sequence: record, then start.
 *
 * The record is sent before the channel is asked for, the way the routed path records before a
 * channel is pinned, and its answer is thrown away: the person already decided and nothing here may
 * change that. Failing to write the row must not stop the conversation, so a rejection is swallowed
 * whole. And because nothing waits on its answer, nothing waits on it at all: it used to be awaited,
 * which put a whole round trip between send and the conversation opening for a row nobody reads.
 * Pure so the sequence can be tested; the hook below binds it to the real calls.
 */
export async function startWithChosen(input: {
  agentId: string;
  text: string;
  record: (text: string, agentId: string) => Promise<unknown>;
  start: (agentId: string, text: string) => Promise<void>;
}): Promise<void> {
  void input.record(input.text, input.agentId).catch(() => undefined);
  await input.start(input.agentId, input.text);
}

/**
 * The Bot a message goes to when OpenBot picks and the server could not: the Bot the person last
 * talked to, else one of their own, and only then the organization's (`newConversationBot`).
 * Undefined only when the person has no Bot at all. Shared by every composer that lets OpenBot pick
 * (home, and a new conversation with nobody in To:).
 */
export function fallbackBot(
  roster: readonly AgentProfile[] | undefined,
): AgentProfile | undefined {
  return newConversationBot(roster);
}

/**
 * Which Bot a message nobody was named for goes to.
 *
 * Routed to the Bot it is for. If routing cannot run, it falls back to the default Bot, unless the
 * message runs a skill (only a Bot that has it may take it) or the routing refused (two Bots share
 * the name the message used, and the person must choose). Pure so the rule can be tested.
 */
export async function pickBotFor(input: {
  text: string;
  /** The `/` skills the message runs. */
  skills: readonly string[];
  roster: readonly AgentProfile[] | undefined;
  route: (
    text: string,
    skills: readonly string[],
  ) => Promise<{ agentId: string }>;
}): Promise<string> {
  let agentId: string | undefined;
  try {
    agentId = (await input.route(input.text, input.skills)).agentId;
  } catch (caught) {
    if (input.skills.length || caught instanceof CoworkerRoutingRefusedError)
      throw caught;
    agentId = fallbackBot(input.roster)?.id;
  }
  if (!agentId)
    throw new Error("There's no Bot to send this to. Try again in a moment.");
  return agentId;
}

/**
 * Start a group from a just-submitted first message: create it with the Bots in the order they were
 * picked, give it the message, then open it. Pure so the order can be tested; nothing is sent or
 * opened when the group could not be made.
 *
 * A group exists to hold that first message, so one whose message did not send is discarded rather
 * than left in everybody's roster as an empty conversation. The send's own error is what the caller
 * sees (the composer keeps the draft for another try); a failed discard is swallowed, because the
 * person's problem is the message, and an empty group is the lesser leftover.
 */
export async function startGroupWith(input: {
  agentIds: string[];
  text: string;
  create: (agentIds: string[]) => Promise<{ id: string }>;
  send: (channelId: string, text: string) => Promise<void>;
  discard: (channelId: string) => Promise<void>;
  open: (channelId: string) => Promise<void>;
}): Promise<void> {
  const group = await input.create(input.agentIds);
  try {
    await input.send(group.id, input.text);
  } catch (error) {
    await input.discard(group.id).catch(() => undefined);
    throw error;
  }
  await input.open(group.id);
}

/**
 * Create a conversation, save the model and thinking effort picked for it, upload the files the
 * first message carries, then open it with that message.
 *
 * The pick is saved and the files are uploaded before the conversation opens, because opening it
 * is what sends the first message, and that message must not run on a model or effort other than
 * the one picked, nor without its files. Either one failing discards the conversation, which
 * exists only to hold that message, and that step's own error is what the caller sees, so the
 * composer keeps the draft. Pure so the order can be tested.
 */
/**
 * Start a shared conversation and send its first message, which names only the Bots the person
 * named. A first message that fails takes the conversation away again, so nothing half-made is
 * left in anybody's list; only a sent one is opened.
 */
export async function startSharedWith(input: {
  agentIds: string[];
  people: string[];
  text: string;
  named: string[];
  /** The group or conversation it is started from, which stays as it is. */
  startedFrom?: string;
  create: (input: {
    agentIds: string[];
    people: string[];
    startedFrom?: string;
  }) => Promise<{ id: string }>;
  send: (
    channelId: string,
    input: { text: string; agentIds: string[] },
  ) => Promise<void>;
  discard: (channelId: string) => Promise<void>;
  open: (channelId: string) => Promise<void>;
}): Promise<void> {
  const made = await input.create({
    agentIds: input.agentIds,
    people: input.people,
    ...(input.startedFrom ? { startedFrom: input.startedFrom } : {}),
  });
  try {
    await input.send(made.id, { text: input.text, agentIds: input.named });
  } catch (error) {
    await input.discard(made.id).catch(() => undefined);
    throw error;
  }
  await input.open(made.id);
}

export async function startWithModel(input: {
  /** Null, or both halves null, when everything is the default and nothing needs saving. */
  pick: ConversationModelInput | null;
  create: () => Promise<{ id: string }>;
  save: (channelId: string, pick: ConversationModelInput) => Promise<unknown>;
  /** Sends the files held for the first message to the new channel. Absent when there are none. */
  upload?: (channelId: string) => Promise<void>;
  discard: (channelId: string) => Promise<void>;
  open: (channelId: string) => Promise<void>;
}): Promise<void> {
  const channel = await input.create();
  const { pick } = input;
  try {
    if (pick && (pick.model !== null || pick.effort !== null)) {
      await input.save(channel.id, pick);
    }
    await input.upload?.(channel.id);
  } catch (error) {
    await input.discard(channel.id).catch(() => undefined);
    throw error;
  }
  await input.open(channel.id);
}

/**
 * What the person typed or attached while their first message was making this conversation, handed
 * on to the conversation's box (`handDraftOn`): typed after Send in the box it was sent from, and
 * typed in the placeholder's box while the Bot was being picked. The conversation's box takes it as
 * it opens, now or whenever they open it, and nothing of it is sent until they press Send there.
 */
function handOnWhatWasTyped(
  channelId: string,
  sentFrom?: string,
  pendingId?: string,
) {
  const to = `conversation:${channelId}`;
  if (sentFrom) handDraftOn(followUpDraftKey(sentFrom), to);
  if (pendingId !== undefined) handDraftOn(startDraftKey(pendingId), to);
}

/**
 * Start a channel from a just-submitted first message, then navigate there.
 *
 * Ordering matters: create, seed the channel cache, stash the first message, then navigate. That
 * keeps the first message visible while the channel thread joins.
 *
 * Started from a placeholder (`pendingId`, see `pending-start.ts`), the conversation replaces the
 * placeholder only while the person is still looking at it. Somebody who went elsewhere while it
 * was being made is not pulled back; the conversation is in their sidebar, and its first message
 * stays stashed until they open it, which is when it is sent. Going back to the placeholder opens
 * it too (`settlePendingStart`).
 */
export function useStartChannel(
  /**
   * The draft of the box the first message is sent from (the composer's `draftKey`). That box keeps
   * the message while the conversation is being made, and lets it go once the conversation has it.
   */
  sentFrom?: string,
) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const createChannel = useMutation(createChannelMutationOptions(queryClient));
  const createGroup = useMutation(createGroupMutationOptions(queryClient));
  const deleteChannel = useMutation(deleteChannelMutationOptions(queryClient));
  const discardFailedStart = useMutation(
    deleteChannelMutationOptions(queryClient, true),
  );

  const start = (
    agentId: string,
    text: string,
    /** A model and effort picked before the conversation existed, saved before its first message runs. */
    pick?: ConversationModelInput | null,
    /** The placeholder this was started behind, if any; see the hook's own comment. */
    pendingId?: string,
    /** Files a held composer kept for the first message (`holdsFilesUntilSent`), not yet uploaded. */
    files: readonly Attachment[] = [],
    firstTaskRun?: FirstTaskRun,
  ) => {
    let attachments: readonly Attachment[] = [];
    /*
     * What the first run is offered is read about its Bot while the conversation is made, not after:
     * the run waits for whatever of it was never read, and on a new conversation that was a round trip
     * or more between the conversation opening and its run leaving (`factsFor`).
     */
    void factsFor(queryClient, agentId);
    return startWithModel({
      pick: pick ?? null,
      create: async () => {
        const channel = await createChannel.mutateAsync([agentId]);
        queryClient.setQueryData(channelKeys.detail(channel.id), channel);
        return channel;
      },
      save: saveConversationModel,
      ...(files.length > 0
        ? {
            upload: async (channelId: string) => {
              attachments = await uploadHeldFiles(channelId, files);
            },
          }
        : {}),
      discard: async (channelId) => {
        await discardFailedStart.mutateAsync(channelId);
      },
      open: async (channelId) => {
        // Kept with its conversation from here until the server has it (`kept-first-message.ts`),
        // so the box it was typed in lets it go.
        stashFirstMessage(channelId, text, attachments, firstTaskRun);
        // Its row in the lists says these words until the server's own line for it arrives.
        noteStartedOpening(channelId, text);
        if (sentFrom) forgetSavedDraft(sentFrom);
        handOnWhatWasTyped(channelId, sentFrom, pendingId);
        if (pendingId !== undefined) {
          // Remembered whether or not they are looking, so coming back to the placeholder opens it.
          settlePendingStart(pendingId, channelId);
          if (router.state.location.pathname !== pendingStartPath(pendingId))
            return;
        }
        await navigate({
          params: { channelId },
          replace: true,
          to: "/channel/$channelId",
        });
      },
    });
  };

  const startGroup = (
    agentIds: string[],
    text: string,
    /** The one Bot the first message is addressed to with `@`, or null for every Bot in turn. */
    agentId: string | null = null,
  ) =>
    startGroupWith({
      agentIds,
      text,
      create: async (ids) => {
        const channel = await createGroup.mutateAsync(ids);
        queryClient.setQueryData(channelKeys.detail(channel.id), channel);
        return channel;
      },
      // The group's id only exists once it is made, so the send's factory is bound here, per
      // group, and run through an observer rather than a hook created ahead of time.
      send: (channelId, message) =>
        new MutationObserver(
          queryClient,
          sendGroupMessageMutationOptions(queryClient, channelId),
        ).mutate({ id: newId(), text: message, agentId }),
      discard: async (channelId) => {
        await deleteChannel.mutateAsync(channelId);
      },
      open: async (channelId) => {
        // The server has the group's first message: the box it was typed in lets it go.
        if (sentFrom) forgetSavedDraft(sentFrom);
        handOnWhatWasTyped(channelId, sentFrom);
        /*
         * Read before it opens, so the group opens on its transcript with the message in it and
         * "Thinking" under it, as the new conversation showed them until now, and not on the
         * shapes of a transcript still loading. A read that fails leaves the group to load it.
         */
        await queryClient.prefetchQuery(groupQueryOptions(channelId));
        return navigate({
          params: { channelId },
          replace: true,
          to: "/group/$channelId",
        });
      },
    });

  /** Bots and people: a shared conversation, whose first message names the Bots named in it. */
  const startShared = (
    agentIds: string[],
    people: string[],
    text: string,
    named: string[],
    startedFrom?: string,
  ) =>
    startSharedWith({
      agentIds,
      people,
      text,
      named,
      ...(startedFrom ? { startedFrom } : {}),
      create: async (input) => {
        const channel = await new MutationObserver(
          queryClient,
          createSharedConversationMutationOptions(queryClient),
        ).mutate(input);
        queryClient.setQueryData(channelKeys.detail(channel.id), channel);
        return channel;
      },
      send: (channelId, message) =>
        new MutationObserver(
          queryClient,
          sendGroupMessageMutationOptions(queryClient, channelId),
        ).mutate({
          id: newId(),
          text: message.text,
          agentId: null,
          ...(message.agentIds.length ? { agentIds: message.agentIds } : {}),
        }),
      discard: async (channelId) => {
        await deleteChannel.mutateAsync(channelId);
      },
      open: async (channelId) => {
        if (sentFrom) forgetSavedDraft(sentFrom);
        await queryClient.prefetchQuery(groupQueryOptions(channelId));
        return navigate({
          params: { channelId },
          replace: true,
          to: "/group/$channelId",
        });
      },
    });

  return {
    pending: createChannel.isPending || createGroup.isPending,
    /** Two or more Bots: a group, answering in the order given. */
    startGroup,
    startShared,
    start,
    /** `start`, for a coworker the person chose: the choice is recorded first. */
    startChosen: (
      agentId: string,
      text: string,
      pick?: ConversationModelInput | null,
      pendingId?: string,
      files?: readonly Attachment[],
      firstTaskRun?: FirstTaskRun,
    ) =>
      startWithChosen({
        agentId,
        text,
        record: routeMessage,
        start: (id, message) =>
          start(id, message, pick, pendingId, files, firstTaskRun),
      }),
    /**
     * `start`, for a message nobody was named for: OpenBot picks the Bot (`pickBotFor`), then the
     * model pick for that Bot is settled (`pickFor`, when the composer offered one), then it starts.
     * Home and a new conversation with nobody in To: both start this way.
     */
    /**
     * The Bot OpenBot picks for a message nobody was named for, as `startPicked` picks it, for a
     * start that goes on differently: a shared conversation with people and no Bot chosen.
     */
    pickBot: (input: {
      text: string;
      skills: readonly string[];
      roster: readonly AgentProfile[] | undefined;
    }) =>
      pickBotFor({
        ...input,
        route: (text, skills) => routeMessage(text, undefined, skills),
      }),
    startPicked: async (input: {
      text: string;
      skills: readonly string[];
      roster: readonly AgentProfile[] | undefined;
      files?: readonly Attachment[];
      pendingId?: string;
      /** The model pick to save for the Bot picked, and what to say once it started when it takes none. */
      pickFor?: (agentId: string) => Promise<{
        pick: ConversationModelInput | null;
        notUsed?: () => void;
      }>;
    }) => {
      const agentId = await pickBotFor({
        text: input.text,
        skills: input.skills,
        roster: input.roster,
        route: (text, skills) => routeMessage(text, undefined, skills),
      });
      const { pick, notUsed } = input.pickFor
        ? await input.pickFor(agentId)
        : { pick: null, notUsed: undefined };
      await start(agentId, input.text, pick, input.pendingId, input.files);
      notUsed?.();
    },
  };
}
