import type { Message } from "@ag-ui/core";
import type { Attachment } from "@copilotkit/react-core/v2";
import {
  MutationObserver,
  type QueryClient,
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
import {
  seedMessage,
  stashFirstMessage,
} from "@/components/channels/transcript-messages";
import { toast } from "@/components/ui/toast";
import { newConversationBot } from "@/lib/agents/default-agent";
import type { AgentProfile } from "@/lib/agents/queries";
import { setConversationSkip } from "@/lib/approvals";
import { factsFor } from "@/lib/copilot/bot-offer";
import { buildFirstRun, holdFirstRunAnswer } from "@/lib/copilot/first-run";
import {
  type FirstRunSource,
  useFirstRunSource,
} from "@/lib/copilot/first-run-source";
import { firstRunBody } from "@/lib/copilot/run-parts";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import {
  createGroupMutationOptions,
  createSharedConversationMutationOptions,
  groupQueryOptions,
  holdsMessage,
  sendGroupMessageMutationOptions,
} from "@/lib/groups";
import { saveConversationModel } from "@/lib/models/mutations";
import type { ConversationModelInput } from "@/lib/models/queries";
import type { FirstTaskRun } from "@/lib/onboarding/first-task";
import { sharesOnboardingData } from "@/lib/onboarding/telemetry";
import { organizationSignal } from "@/lib/organizations/current";
import { addressedByName, severalNamedSaid } from "./addressed-by-name";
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
import { routeMessage } from "./route";
import { outcomeUnknown, type StartTry, startTry } from "./start-try";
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
 * The default Bot: where a message nobody was named for goes (`newConversationBot`). Undefined only
 * when the person has no Bot at all. Shared by every composer that sends without a Bot named (home,
 * a new conversation with nobody in To:, the Routines box), so each says and sends to the same one.
 */
export function fallbackBot(
  roster: readonly AgentProfile[] | undefined,
): AgentProfile | undefined {
  return newConversationBot(roster);
}

/** Said when a message's `/` skills are on none of the person's Bots. */
export const NO_BOT_HAS_THE_SKILLS =
  "No Bot offers all the selected skills. Choose different skills or a Bot with @.";

/**
 * Which Bot a message nobody was named for goes to: the default Bot, picked here, with no request
 * and no model call.
 *
 * NO MODEL PICKS THE BOT (harness round, 16 Dec 2026). An untagged message used to be sent to the
 * server first (`POST /conversations/route`), where a small model read it against every Bot's role
 * and chose one: 0.7 to 1.8 s locally and about 2.4 s on Cloud, in front of the run, on every new
 * conversation. Claude Code makes no model call before a run, and none of the leaders guesses the
 * recipient: ChatGPT, Teams and Slack take an explicit `@`, and a plain message goes to the default.
 * So an untagged message goes to the default Bot, and `@` chooses another.
 *
 * A message that speaks to a Bot by its name ("Chief of Staff, plan my week", "ask Writer to …")
 * goes to that Bot (`addressedByName`): the names as written, matched here, still with no request
 * and no model. The server's route matched names this way before it asked its model, and taking the
 * call away took the name match with it (Onboarding Email 1, 18 Dec 2026). Two Bots named refuses,
 * so the person picks one with `@`.
 *
 * One rule stays: a message that runs `/` skills goes only to a Bot whose runs have them. The
 * default Bot when it does, else the first Bot that does in the same order (`botsFor` is what the
 * `/` menu itself was built from). None at all refuses, and the composer keeps the message.
 */
export function pickBotFor(input: {
  /** The message's words, for a Bot it speaks to by name. */
  text?: string;
  /** The `/` skills the message runs. */
  skills: readonly string[];
  roster: readonly AgentProfile[] | undefined;
  /** The ids of the Bots whose runs have a skill (`useAnyBotSkillCommands`). */
  botsFor?: (slug: string) => readonly string[];
}): string {
  const fallback = fallbackBot(input.roster);
  if (!fallback)
    throw new Error("There's no Bot to send this to. Try again in a moment.");
  const holds = (agentId: string) =>
    input.skills.every((slug) => input.botsFor?.(slug).includes(agentId));
  const roster = input.roster ?? [];
  if (input.text) {
    // Only a Bot that can take the message's skills can be the one it names, as the server had it.
    const named = addressedByName(
      input.text,
      input.skills.length ? roster.filter((agent) => holds(agent.id)) : roster,
    );
    if (named.kind === "one") return named.bot.id;
    if (named.kind === "several") throw new Error(severalNamedSaid(named));
  }
  if (input.skills.length === 0) return fallback.id;
  const holder = [
    fallback,
    ...roster.filter((agent) => agent.id !== fallback.id),
  ].find((agent) => holds(agent.id));
  if (!holder) throw new Error(NO_BOT_HAS_THE_SKILLS);
  return holder.id;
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
  /** Saves what was picked for the conversation before its first message, when something was. */
  prepare?: (() => Promise<unknown>) | undefined;
  send: (channelId: string, text: string) => Promise<void>;
  /** Whether the first message is in the conversation after all, read when the send's outcome is unknown. */
  arrived: (channelId: string) => Promise<boolean>;
  discard: (channelId: string) => Promise<void>;
  open: (channelId: string) => Promise<void>;
}): Promise<void> {
  const group = await input.create(input.agentIds);
  let sending = false;
  try {
    await input.prepare?.();
    sending = true;
    await input.send(group.id, input.text);
  } catch (error) {
    await settleFirstSend({
      error,
      channelId: group.id,
      // Before the send, nothing of the message went: the group holds nothing.
      outcome: sending
        ? await firstSendOutcome(error, group.id, input.arrived)
        : "not there",
      discard: input.discard,
      open: input.open,
    });
    return;
  }
  await input.open(group.id);
}

/**
 * Whether a request that failed is a refusal the server answered: a 4xx it sent back, so nothing of it
 * was done. A 408 is not one (the request timed out on its way and may have been carried out), nor is
 * a first request with the same key still being answered (`IDEMPOTENCY_IN_PROGRESS`). Anything else (no
 * answer at all, a 5xx) leaves the outcome unknown. The same rule keeps a start's key for Try again
 * (`outcomeUnknown`).
 */
export function answeredRefusal(error: unknown): boolean {
  // The same rule a first message's try is kept by (`start-try.ts`), so the two never disagree.
  return !outcomeUnknown(error);
}

/**
 * WHERE A FIRST MESSAGE THAT SEEMED TO FAIL WENT: one of three answers, never a guess.
 *
 * - "not there": the server refused it (`answeredRefusal`), or the conversation was read and the
 *   message, by its own id, is not in it.
 * - "arrived": the conversation was read and the message is in it. The answer was lost on the way back.
 * - "unknown": no answer came and the read failed too.
 *
 * A send can reach the server and lose only its answer (a dropped connection, a timeout, a 5xx). The
 * conversation then already holds the person's message, and discarding it deleted the message, and in a
 * shared conversation deleted it for everybody in it. So the conversation is read for the message
 * before anything is discarded, and a read that fails is not taken to mean "not there".
 */
async function firstSendOutcome(
  error: unknown,
  channelId: string,
  arrived: (channelId: string) => Promise<boolean>,
): Promise<"arrived" | "not there" | "unknown"> {
  if (answeredRefusal(error)) return "not there";
  try {
    return (await arrived(channelId)) ? "arrived" : "not there";
  } catch {
    return "unknown";
  }
}

/**
 * What a first message's outcome does: "arrived" opens the conversation; "not there" discards it,
 * which held nothing, and throws the send's error so the box keeps the words; "unknown" discards
 * nothing, since the server may hold the message and a delete would take it away, and throws the
 * send's error so the box keeps the words and says the send failed. The conversation stays in the
 * list, with the message if it went.
 */
async function settleFirstSend(input: {
  error: unknown;
  channelId: string;
  outcome: "arrived" | "not there" | "unknown";
  discard: (channelId: string) => Promise<void>;
  open: (channelId: string) => Promise<void>;
}): Promise<void> {
  if (input.outcome === "arrived") {
    await input.open(input.channelId);
    return;
  }
  if (input.outcome === "not there")
    await input.discard(input.channelId).catch(() => undefined);
  throw input.error;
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
  /** Whether the first message is in the conversation after all, read when the send's outcome is unknown. */
  arrived: (channelId: string) => Promise<boolean>;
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
    await settleFirstSend({
      error,
      channelId: made.id,
      outcome: await firstSendOutcome(error, made.id, input.arrived),
      discard: input.discard,
      open: input.open,
    });
    return;
  }
  await input.open(made.id);
}

export async function startWithModel(input: {
  /** Null, or both halves null, when everything is the default and nothing needs saving. */
  pick: ConversationModelInput | null;
  create: () => Promise<{ id: string }>;
  save: (channelId: string, pick: ConversationModelInput) => Promise<unknown>;
  /**
   * Saves how the conversation asks, when the person picked that before it existed. First, and before
   * it opens: its first message must not run asking less, or more, than they chose.
   */
  prepare?: (() => Promise<unknown>) | undefined;
  /** Sends the files held for the first message to the new channel. Absent when there are none. */
  upload?: (channelId: string) => Promise<void>;
  discard: (channelId: string) => Promise<void>;
  open: (channelId: string) => Promise<void>;
}): Promise<void> {
  const channel = await input.create();
  const { pick } = input;
  try {
    await input.prepare?.();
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

/** `going`, telling its try once it has come back, whichever way (`StartTry.settled`). */
function whenBack<T>(attempt: StartTry, going: Promise<T>): Promise<T> {
  return going.finally(() => attempt.settled());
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
 * What a group or shared conversation does when its first message seems not to have sent: look for
 * the message by its own id, and discard the conversation only once the server refused the message or
 * the read found it is not there (`firstSendOutcome`).
 *
 * The discard is a delete, sent only for a conversation known to hold nothing. It goes marked as a
 * failed start (`discardFailedStart`), which this release's server refuses (409
 * CONVERSATION_HAS_MESSAGES) once a message is in. A server released before it deletes the conversation
 * for everybody in it whatever it holds, so the app doesn't lean on that refusal: it never sends the
 * discard while the server may hold the message. A plain delete here once removed a shared
 * conversation, with the message in it, for everybody when the first send's answer was lost on the way
 * back.
 */
/** Whether a pick asks for a model or an effort of its own. */
function pickSays(pick: ConversationModelInput | null | undefined): boolean {
  return pick != null && (pick.model !== null || pick.effort !== null);
}

/**
 * Said when a first message's run went with an earlier try, before a model or approvals were picked.
 * Its try again sends that first try's body under its key (`startTry`), which the server may have
 * started already: the picks are saved for the conversation, and apply from the next message.
 */
function sayFirstRunWithoutPicks() {
  toast.add({
    id: "first-run-without-picks",
    type: "info",
    title:
      "Your first message was already on its way, so its answer doesn't use what you picked since. Your next messages do.",
  });
}

export function failedStart(
  queryClient: QueryClient,
  messageId: string,
  signal = organizationSignal(),
) {
  const discard = deleteChannelMutationOptions(queryClient, true, signal);
  return {
    arrived: (channelId: string) => holdsMessage(channelId, messageId, signal),
    discard: async (channelId: string) => {
      await new MutationObserver(queryClient, discard).mutate(channelId);
    },
  };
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
  /**
   * Skip approvals as picked in that box: true or false for this conversation, null or nothing to
   * follow the Bot's own setting.
   */
  skipApprovals: boolean | null = null,
) {
  // A first send may span several requests. A later step must never use the next workspace's
  // address, even on a trip straight back. Leaving a route within this workspace is different:
  // Home already opened the pending conversation and its first send should finish.
  const signal = organizationSignal();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const createChannel = useMutation(
    createChannelMutationOptions(queryClient, signal),
  );
  const createGroup = useMutation(
    createGroupMutationOptions(queryClient, signal),
  );
  const discardFailedStart = useMutation(
    deleteChannelMutationOptions(queryClient, true, signal),
  );
  const source = useFirstRunSource();

  /** A new conversation's first run, built as its screen would send it, and the form it is sent in. */
  const firstRunFor = async (
    from: () => FirstRunSource,
    botId: string,
    message: Message,
    firstTaskRun?: FirstTaskRun,
  ) => {
    const built = await buildFirstRun({
      ...from(),
      queries: queryClient,
      botId,
      message,
    });
    /*
     * Onboarding's first task goes as the screen's own run marks it (`deliver`): its id, and, where
     * the person shares onboarding data, the marker the server joins the run to the onboarding
     * attempt by. Without them the run the server starts here is never joined.
     */
    const run = firstTaskRun
      ? {
          ...built,
          runId: firstTaskRun.runId,
          ...((await sharesOnboardingData())
            ? {
                forwardedProps: {
                  ...built.forwardedProps,
                  openbotOnboarding: firstTaskRun,
                },
              }
            : {}),
        }
      : built;
    const { body, carried } = await firstRunBody(run, queryClient);
    // The server sets the thread: the conversation's, made in the same request.
    const { threadId: _setByTheServer, ...sendable } = body;
    return { run, body: sendable, carried };
  };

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
     * THE FIRST RUN GOES WITH THE REQUEST THAT MAKES THE CONVERSATION, where the server takes it
     * (`lib/copilot/first-run.ts`): built here, started by the server as it makes the conversation,
     * and answered to the screen's own first run. Not with a model pick or a choice about
     * approvals to save, or files to upload, first, which the run must not leave without: those start
     * as before.
     *
     * ONLY WHERE THE SCREEN JOINS RUNS THROUGH THE THREAD'S GATEWAY (Intelligence mode). Where the
     * runtime streams each run on its own request (`sse`, OpenBot run on this computer), the server
     * reads the run it starts to its end before it answers, so the conversation opened only once
     * the Bot was done, and its screen's run, answered with that stream as JSON, ended at once:
     * the message sat with nothing under it until the reply was read back (self-contained preview,
     * 21 Dec 2026). There the screen posts its own run and streams it, "Thinking" under it.
     */
    const withRun =
      source !== null &&
      source().copilotkit.runtimeMode === "intelligence" &&
      queryClient.getQueryData<DeploymentCapabilities>(
        deploymentKeys.capabilities(),
      )?.firstRunInCreate === true &&
      files.length === 0 &&
      skipApprovals === null &&
      !pickSays(pick);
    /** The first message's id, once its run started with the conversation. */
    let firstId: string | undefined;
    /** The first run went, with an earlier try, without a model or approvals picked since. */
    let ranWithoutPicks = false;
    let threadId = "";
    /*
     * What the first run is offered is read about its Bot while the conversation is made, not after:
     * the run waits for whatever of it was never read, and on a new conversation that was a round trip
     * or more between the conversation opening and its run leaving (`factsFor`).
     */
    if (!withRun) void factsFor(queryClient, agentId);
    // The same words to the same Bot from the same box, tried again once the first try came back,
    // get the conversation the first try made (`startTry`).
    signal.throwIfAborted();
    const attempt = startTry(sentFrom ?? "", [
      "one",
      agentId,
      text,
      files.map((file) => file.id),
    ]);
    const going = startWithModel({
      pick: pick ?? null,
      create: async () => {
        const id = attempt.messageId;
        /*
         * Whether the run goes with the request is part of its body, so it is decided with the body,
         * once per try (`startTry`): a try again sends what the first try sent under its key, whatever
         * the pick, skip approvals or the capabilities say now. A pick or a choice about approvals made
         * since is saved on the conversation once it is there (`startWithModel`), and said where the
         * first run went without it. A run that can't be built goes as before: the screen sends its own.
         */
        const { first } = await attempt.body(async () => ({
          first:
            withRun && source
              ? await firstRunFor(
                  source,
                  agentId,
                  seedMessage(text, id),
                  firstTaskRun,
                ).catch(() => undefined)
              : undefined,
        }));
        // A model or approvals picked since the first try, whose run went without them: saved for the
        // conversation as it opens, and said.
        if (first && !withRun && (pickSays(pick) || skipApprovals !== null))
          ranWithoutPicks = true;
        signal.throwIfAborted();
        const { firstRun, ...channel } = await createChannel
          .mutateAsync({
            agentIds: [agentId],
            ...(first ? { run: first.body } : {}),
            key: attempt.key,
          })
          .catch((error: unknown) => {
            attempt.failed(error);
            throw error;
          });
        signal.throwIfAborted();
        if (first && firstRun) {
          holdFirstRunAnswer(channel.threadId, {
            ...firstRun,
            sent: first.run,
            carried: first.carried,
          });
          firstId = id;
        }
        threadId = channel.threadId;
        return channel;
      },
      prepare:
        skipApprovals === null
          ? undefined
          : () => {
              signal.throwIfAborted();
              return setConversationSkip(threadId, skipApprovals);
            },
      save: (channelId, model) => {
        signal.throwIfAborted();
        return saveConversationModel(channelId, model);
      },
      ...(files.length > 0
        ? {
            upload: async (channelId: string) => {
              signal.throwIfAborted();
              attachments = await uploadHeldFiles(channelId, files);
            },
          }
        : {}),
      discard: async (channelId) => {
        await discardFailedStart.mutateAsync(channelId);
        attempt.done();
      },
      open: async (channelId) => {
        signal.throwIfAborted();
        attempt.done();
        if (ranWithoutPicks) sayFirstRunWithoutPicks();
        // Kept with its conversation from here until the server has it (`kept-first-message.ts`),
        // so the box it was typed in lets it go.
        const keep = () =>
          stashFirstMessage(
            channelId,
            text,
            attachments,
            firstId,
            firstTaskRun,
          );
        const kept = keep();
        // Its row in the lists says these words until the server's own line for it arrives.
        noteStartedOpening(channelId, text);
        if (sentFrom) forgetSavedDraft(sentFrom);
        // No room for both: kept in the room the box's copy left.
        if (!kept) keep();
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
    return whenBack(attempt, going);
  };

  const startGroup = (
    agentIds: string[],
    text: string,
    /** The one Bot the first message is addressed to with `@`, or null for every Bot in turn. */
    agentId: string | null = null,
  ) => {
    let threadId = "";
    // Tried again, the same group and the same first message (`startTry`).
    signal.throwIfAborted();
    const attempt = startTry(sentFrom ?? "", [
      "group",
      agentIds,
      text,
      agentId,
    ]);
    // The first message's own id, so a send whose answer was lost can be looked for by it.
    const messageId = attempt.messageId;
    const failed = failedStart(queryClient, messageId, signal);
    const going = startGroupWith({
      agentIds,
      text,
      create: async (ids) => {
        const channel = await createGroup
          .mutateAsync({ agentIds: ids, key: attempt.key })
          .catch((error: unknown) => {
            attempt.failed(error);
            throw error;
          });
        signal.throwIfAborted();
        threadId = channel.threadId;
        return channel;
      },
      prepare:
        skipApprovals === null
          ? undefined
          : () => {
              signal.throwIfAborted();
              return setConversationSkip(threadId, skipApprovals);
            },
      // The group's id only exists once it is made, so the send's factory is bound here, per
      // group, and run through an observer rather than a hook created ahead of time.
      send: (channelId, message) =>
        new MutationObserver(
          queryClient,
          sendGroupMessageMutationOptions(queryClient, channelId, signal),
        ).mutate({ id: messageId, text: message, agentId }),
      arrived: failed.arrived,
      discard: async (channelId) => {
        await failed.discard(channelId);
        attempt.done();
      },
      open: async (channelId) => {
        signal.throwIfAborted();
        attempt.done();
        // The server has the group's first message: the box it was typed in lets it go.
        if (sentFrom) forgetSavedDraft(sentFrom);
        handOnWhatWasTyped(channelId, sentFrom);
        /*
         * Read before it opens, so the group opens on its transcript with the message in it and
         * "Thinking" under it, as the new conversation showed them until now, and not on the
         * shapes of a transcript still loading. A read that fails leaves the group to load it.
         */
        await queryClient.prefetchQuery(groupQueryOptions(channelId));
        if (signal.aborted) return;
        return navigate({
          params: { channelId },
          replace: true,
          to: "/group/$channelId",
        });
      },
    });
    return whenBack(attempt, going);
  };

  /** Bots and people: a shared conversation, whose first message names the Bots named in it. */
  const startShared = (
    agentIds: string[],
    people: string[],
    text: string,
    named: string[],
    startedFrom?: string,
  ) => {
    // Tried again, the same conversation and the same first message (`startTry`).
    signal.throwIfAborted();
    const attempt = startTry(sentFrom ?? "", [
      "shared",
      agentIds,
      people,
      text,
      named,
      startedFrom ?? null,
    ]);
    // The first message's own id, so a send whose answer was lost can be looked for by it.
    const messageId = attempt.messageId;
    const failed = failedStart(queryClient, messageId, signal);
    const going = startSharedWith({
      agentIds,
      people,
      text,
      named,
      ...(startedFrom ? { startedFrom } : {}),
      create: async (input) => {
        const channel = await new MutationObserver(
          queryClient,
          createSharedConversationMutationOptions(queryClient, signal),
        )
          .mutate({ ...input, key: attempt.key })
          .catch((error: unknown) => {
            attempt.failed(error);
            throw error;
          });
        signal.throwIfAborted();
        queryClient.setQueryData(channelKeys.detail(channel.id), channel);
        return channel;
      },
      send: (channelId, message) =>
        new MutationObserver(
          queryClient,
          sendGroupMessageMutationOptions(queryClient, channelId, signal),
        ).mutate({
          id: messageId,
          text: message.text,
          agentId: null,
          ...(message.agentIds.length ? { agentIds: message.agentIds } : {}),
        }),
      arrived: failed.arrived,
      discard: async (channelId) => {
        await failed.discard(channelId);
        attempt.done();
      },
      open: async (channelId) => {
        signal.throwIfAborted();
        attempt.done();
        if (sentFrom) forgetSavedDraft(sentFrom);
        await queryClient.prefetchQuery(groupQueryOptions(channelId));
        if (signal.aborted) return;
        return navigate({
          params: { channelId },
          replace: true,
          to: "/group/$channelId",
        });
      },
    });
    return whenBack(attempt, going);
  };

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
        record: (text, agentId) => {
          signal.throwIfAborted();
          return routeMessage(text, agentId);
        },
        start: (id, message) =>
          start(id, message, pick, pendingId, files, firstTaskRun),
      }),
    /**
     * The Bot a message nobody was named for goes to, as `startPicked` picks it (the default Bot, no
     * request), for a start that goes on differently: a shared conversation with people and no Bot
     * chosen.
     */
    pickBot: (input: {
      /** The message's words, for a Bot it speaks to by name. */
      text?: string;
      skills: readonly string[];
      roster: readonly AgentProfile[] | undefined;
      /** The ids of the Bots whose runs have a skill, for a message that runs `/` skills. */
      botsFor?: (slug: string) => readonly string[];
    }) => pickBotFor(input),
    /**
     * `start`, for a message nobody was named for: it goes to the default Bot (`pickBotFor`, no
     * request), then the model pick for that Bot is settled (`pickFor`, when the composer offered
     * one), then it starts. Home and a new conversation with nobody in To: both start this way.
     */
    startPicked: async (input: {
      text: string;
      skills: readonly string[];
      roster: readonly AgentProfile[] | undefined;
      /** The ids of the Bots whose runs have a skill, for a message that runs `/` skills. */
      botsFor?: (slug: string) => readonly string[];
      files?: readonly Attachment[];
      pendingId?: string;
      /** The model pick to save for the Bot picked, and what to say once it started when it takes none. */
      pickFor?: (agentId: string) => Promise<{
        pick: ConversationModelInput | null;
        notUsed?: () => void;
      }>;
      /** Told the Bot as soon as it is picked, before the conversation is made, to show it. */
      onPicked?: (agentId: string) => void;
    }) => {
      const agentId = pickBotFor({
        text: input.text,
        skills: input.skills,
        roster: input.roster,
        ...(input.botsFor ? { botsFor: input.botsFor } : {}),
      });
      input.onPicked?.(agentId);
      const { pick, notUsed } = input.pickFor
        ? await input.pickFor(agentId)
        : { pick: null, notUsed: undefined };
      await start(agentId, input.text, pick, input.pendingId, input.files);
      if (!signal.aborted) notUsed?.();
    },
  };
}
