import type { Message } from "@ag-ui/core";
import type { AbstractAgent } from "@copilotkit/react-core/v2";
import { CHECKS_SAID } from "@openbot/shared/coordinator";
import { handBackWork } from "@openbot/shared/hand-back-words";
import {
  type TranscriptHead,
  transcriptHead,
} from "@openbot/shared/transcript-head";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import type { ComposerMenuRow } from "@/components/channels/composer/message-options";
import type { JobHeld } from "@/components/channels/cut-off-word";
import { botItSitsUnder } from "@/lib/channels/kind";
import { useOpenedUnread } from "@/lib/channels/mark-read";
import type { AgentChannel } from "@/lib/channels/queries";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { useMainChats } from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import { failureSaid } from "@/lib/load-failure";
import {
  canHandBack,
  composerLocked,
  type DrivenChat,
  driverOf,
  type Waiting,
} from "@/lib/main-chat/driver";
import { useWorkTags } from "@/lib/main-chat/live-work";
import { useTakeOver } from "@/lib/main-chat/mutations";
import {
  type ChatPlace,
  canTag,
  type SendScope,
  sendScope,
} from "@/lib/main-chat/send-scope";
import {
  hiddenIds,
  shownWork,
  type WorkEntry,
} from "@/lib/main-chat/shown-work";
import {
  type Divider,
  type DividerLabel,
  dividerRow,
  nextDivider,
} from "@/lib/main-chat/unread-divider";
import { useConversationJobs } from "@/lib/tasks/conversation-jobs";
import { stopTaskMutationOptions } from "@/lib/tasks/mutations";
import {
  endedAt,
  endingPlaces,
  jobAtWork,
  jobEnded,
  jobEndedLabel,
  jobEndings,
  jobEndStands,
  jobHeld,
  jobKeepsItsBotDriving,
  notedOnArrival,
  type SaidLine,
  type SeenOnArrival,
  stoppedByYou,
  subthreadJob,
} from "@/lib/tasks/queries";
import { DriverBar } from "./driver-bar";
import { HandBackDialog } from "./hand-back-dialog";
import type { JobEndedView } from "./job-ended";
import { MainChatStack } from "./main-chat-stack";
import { type ScopeBot, SendScopeLine } from "./send-scope-line";
import { useHandBackBlockers } from "./use-hand-back-blockers";

export type MainChatViewInput = {
  channel: AgentChannel;
  agent: Pick<AbstractAgent, "subscribe">;
  /** The transcript as drawn, oldest first. */
  messages: readonly Readonly<Message>[];
  /** The Bots the person can tag, by id. */
  bots: ReadonlyMap<string, ScopeBot>;
  /** The message is a reply to a job (the dock's reply band): the scope line gives way to it. */
  replying?: boolean;
  /** What waits on the person in this subthread. */
  waiting?: Waiting;
  computerStep?: boolean;
  inCall?: boolean;
  /** Whether a job is open work (`shownWork`). Until the jobs list is wired, every tagged job is. */
  isOpen?: (jobId: string) => boolean;
  /** Whether a request was decided anywhere (the requests API). */
  isAnswered?: (requestId: string) => boolean;
  /** Whether a request shows in the dock: its question doesn't count as unread. */
  inDock?: (requestId: string) => boolean;
  /** Brings the waiting request forward where it is decided, for the driver bar's Review button. */
  onReview?: (requestId: string) => void;
};

export type MainChatView = {
  hiddenMessages?: ReadonlySet<string>;
  divider?: { at: string; label: DividerLabel };
  onFollowing?: (following: boolean) => void;
  aboveComposer?: ReactNode;
  /** The box's own top line: what Send will do with the tagged Bots. */
  composerHeader?: ReactNode;
  inPlaceOfComposer?: ReactNode;
  /** Whether the message box may tag several Bots. */
  severalAgents?: boolean;
  /** Tell it the person sent: the unread line goes. */
  onSent?: () => void;
  /** Rows for the message box's + menu: Hand back, in a subthread the person took over. */
  composerMenuRows?: readonly ComposerMenuRow[];
  /** Told every Bot tagged in the box. */
  onTaggedChange?: (agentIds: readonly string[]) => void;
  /** What Send will do with the tagged Bots (`useMainChatSend`), or null for an ordinary message. */
  scope?: SendScope | null;
  /**
   * Which Bots the box's @ offers (`canTag`): any of the person's Bots, not only the conversation's,
   * since a tag here starts a subthread or adds a Bot. Absent: the conversation's own, as today.
   */
  taggable?: (botId: string) => boolean;
  /** The finish of the chat's Bot, set on the whole conversation (`finishAttributes`). */
  finish?: string;
  /** The transcript's name: "Chat with {Bot}" or "Subthread, {title}". */
  transcriptLabel?: string;
  /**
   * What heads the transcript, by the one rule every app keeps (`transcriptHead`): an empty main
   * chat's first view (`FirstGreeting`), an empty subthread the person started's (`SubthreadFirstView`),
   * the Bot's introduction, or nothing, as in every subthread with something said in it and every one
   * a Bot started.
   */
  head?: TranscriptHead;
  /**
   * The person stopped this subthread's job: the step their Stop cut off says "Stopped", the job's
   * own word, in place of "interrupted" (`JobStoppedByYou`).
   */
  jobStoppedByYou?: boolean;
  /**
   * This subthread's job as far as the person's take over goes (`JobHeldSteps`): held by them now
   * (`jobHeld`), and the steps a take over cut (`heldSteps`), which read "held", never "interrupted".
   */
  jobHeld?: JobHeld;
  /**
   * This subthread's job is at work (`jobAtWork`): a step cut off at its very end is being carried
   * on, after Hand back, an answer or an approval, and reads as under way, never "interrupted".
   */
  jobCarriesOn?: boolean;
  /**
   * How this subthread's job ended, once it has (`jobEnded`): its last line and where it stands,
   * drawn at the end of the subthread (`JobEnded`). Absent while it is under way, and with no job.
   */
  jobEnded?: JobEndedView;
};

const OFF: MainChatView = {};
const ALWAYS_OPEN = () => true;
const NEVER = () => false;

/** The Bots the person can tag, by id, from the Bot list the screen already reads. */
export function scopeBots(
  profiles:
    | readonly {
        id: string;
        name: string;
        avatarSeed?: string | null;
        finish?: string | null;
      }[]
    | undefined,
): ReadonlyMap<string, ScopeBot> {
  return new Map(
    (profiles ?? []).map((profile) => [
      profile.id,
      {
        id: profile.id,
        name: profile.name,
        // No seed: a Bot with no record here, the neutral orb, never a colour from its id.
        seed: profile.avatarSeed ?? null,
        finish: profile.finish ?? null,
      },
    ]),
  );
}

/** What a conversation's screen takes from `useMainChatView`, without what it reads itself. */
export function mainChatProps({
  scope: _readBySend,
  onSent: _calledOnSend,
  taggable: _readByThePicker,
  head: _drawnByTheScreen,
  ...props
}: MainChatView): Omit<MainChatView, "scope" | "onSent" | "taggable" | "head"> {
  return props;
}

/** Where a conversation sits: a Bot's main chat, one of its subthreads, or neither. */
export function chatPlaceOf(channel: AgentChannel): ChatPlace | null {
  const lead = botItSitsUnder(channel);
  if (lead === undefined) return null;
  if (channel.main === true) return { kind: "main", lead };
  if (channel.originConversationId)
    return {
      kind: "subthread",
      lead,
      partners: channel.agentIds.filter((id) => id !== lead),
    };
  return null;
}

/**
 * EVERYTHING A BOT'S MAIN CHAT AND ITS SUBTHREADS ADD TO A CONVERSATION'S SCREEN, IN ONE PLACE.
 *
 * Off (today's app, `useMainChats` false, or a conversation that is neither) it adds nothing. On, it
 * gives the conversation's screen what to leave out of the transcript (`shownWork`), where the unread
 * line goes (`nextDivider`), the message box's own top line (the line that says what Send will do), and in a subthread its Bot drives, the bar with Take over in place of the box.
 */
export function useMainChatView(input: MainChatViewInput): MainChatView {
  const on = useMainChats();
  const place = on ? chatPlaceOf(input.channel) : null;
  const tags = useWorkTags(input.agent, input.channel.id, place !== null);
  const takeOver = useTakeOver(input.channel.id);
  /*
   * THE JOB THE BOT DOES IN THIS SUBTHREAD, while it is under way (`jobUnderWay`): what the bar's Stop
   * stops, the same server stop as its row's Stop in the conversation that handed it out (stopTask),
   * so every run of that job ends, its helpers with it, and nothing else. With none under way, the
   * subthread's newest job (`latest`): once it has ended its Bot no longer drives here
   * (`jobKeepsItsBotDriving`), so there is no driver bar at all and the message box is the person's;
   * and where the person stopped it, the step their Stop cut off says "Stopped", not "interrupted".
   *
   * FOUND ON STAGING (1.5): a job whose request at the Bot's browser had ended, and then one the
   * person stopped, still read "{Bot} is driving" with Take over, because the bar read who drives
   * the subthread and never whether its job was still going.
   */
  // Each of its jobs as its own read holds it, not as a row of the whole list (`useConversationJobs`).
  const ownJobs = useConversationJobs(
    { channelId: input.channel.id },
    place?.kind === "subthread",
  );
  const jobs = useMemo(
    () => (ownJobs ? subthreadJob(ownJobs) : undefined),
    [ownJobs],
  );
  const job = jobs?.live ?? null;
  const latestJob = jobs?.latest ?? null;
  /*
   * WHAT THE PERSON'S TAKE OVER HOLDS: the job, while they hold it, and the steps it cut, for good
   * (`JobHeldSteps`). One value per change of either, so the transcript isn't drawn again for nothing.
   */
  const heldNow = jobHeld(latestJob);
  const heldKey = (latestJob?.heldSteps ?? []).join("\u0001");
  const heldView = useMemo<JobHeld | null>(
    () =>
      heldNow || heldKey
        ? {
            now: heldNow,
            steps: new Set(heldKey ? heldKey.split("\u0001") : []),
          }
        : null,
    [heldNow, heldKey],
  );
  /*
   * How the subthread's job ended, by the one rule (`jobEnded`), while that end is where the
   * conversation stands (`jobEndStands`): once the person writes there again, or the job carries on,
   * the strip goes and the live state shows. Each line it ended on stays in the history, in its
   * place (`endingPlaces`). Read from the job's state and the newest messages, live and after a
   * reload; what was already on screen when each end arrived (`notedOnArrival`) places what has no
   * time yet.
   */
  const said = useMemo<SaidLine[]>(
    () =>
      input.messages
        .filter(
          (message) => message.role === "user" || message.role === "assistant",
        )
        .map((message) => {
          const at: unknown = (message as { createdAt?: unknown }).createdAt;
          return {
            id: message.id,
            person: message.role === "user",
            ...(typeof at === "string" && Number.isFinite(Date.parse(at))
              ? { at }
              : {}),
          };
        }),
    [input.messages],
  );
  const endings = jobEndings(latestJob);
  const arrivals = useRef<{ channel: string; held: SeenOnArrival }>({
    channel: input.channel.id,
    held: new Map(),
  });
  if (arrivals.current.channel !== input.channel.id)
    arrivals.current = { channel: input.channel.id, held: new Map() };
  const moment = endedAt(latestJob);
  arrivals.current.held = notedOnArrival(
    arrivals.current.held,
    [...endings.map((ending) => ending.at), ...(moment ? [moment] : [])],
    said,
  );
  const ended = jobEndStands(latestJob, said, arrivals.current.held)
    ? jobEnded(latestJob)
    : null;
  const endedLabel = ended ? jobEndedLabel(latestJob) : null;
  const endingsPlaced = endingPlaces(endings, said, arrivals.current.held).map(
    (before, at) => ({
      text: endings[at]?.text ?? "",
      at: endings[at]?.at ?? "",
      before:
        before === null
          ? null
          : {
              id: before,
              rows:
                (
                  input.messages.find((message) => message.id === before) as
                    | { toolCalls?: readonly { id: string }[] }
                    | undefined
                )?.toolCalls?.map((call) => call.id) ?? [],
            },
    }),
  );
  const queryClient = useQueryClient();
  const stopJob = useMutation(stopTaskMutationOptions(queryClient));
  const [handingBack, setHandingBack] = useState(false);
  // What Hand back waits on and what it keeps, read from the conversation itself.
  const handBack = useHandBackBlockers(input.channel.id, input.inCall === true);
  const listed = useListedBot();
  // Read as the dialog opens: the box is behind it until it closes.
  const [unsent, setUnsent] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [tagged, setTagged] = useState<readonly string[]>([]);
  // Where the person left off, from the server's read of the conversation (`useOpenedUnread`).
  const openedUnread = useOpenedUnread(input.channel.id);

  const entries = useMemo<WorkEntry[]>(
    () =>
      input.messages
        .filter(
          (message) => message.role === "user" || message.role === "assistant",
        )
        .map((message) => ({
          id: message.id,
          from: message.role === "user" ? "person" : "bot",
          tag: tags.get(message.id) ?? null,
        })),
    [input.messages, tags],
  );

  const shown = useMemo(
    () =>
      shownWork(
        entries,
        input.isOpen ?? ALWAYS_OPEN,
        input.isAnswered ?? NEVER,
      ),
    [entries, input.isOpen, input.isAnswered],
  );
  const hidden = useMemo(() => hiddenIds(shown), [shown]);

  /* The unread line: placed once when the history is first drawn, moved only by what arrives while
   * the person reads further up, and gone when they send. */
  const [divider, setDivider] = useState<Divider | null>(null);
  const opened = useRef(false);
  const seen = useRef(new Set<string>());
  const following = useRef(true);
  const inMain = place?.kind === "main";
  const readThroughOnOpen = useRef(() => openedUnread().readThrough);
  readThroughOnOpen.current = () => openedUnread().readThrough;
  const inDock = useRef(input.inDock);
  inDock.current = input.inDock;
  useEffect(() => {
    if (!inMain || entries.length === 0) return;
    const dock = inDock.current ? { inDock: inDock.current } : {};
    if (!opened.current) {
      opened.current = true;
      for (const entry of entries) seen.current.add(entry.id);
      setDivider(
        nextDivider(null, {
          type: "opened",
          entries,
          readThrough: readThroughOnOpen.current(),
          ...dock,
        }),
      );
      return;
    }
    const arrived = entries
      .map((entry) => entry.id)
      .filter((id) => !seen.current.has(id));
    if (arrived.length === 0) return;
    for (const id of arrived) seen.current.add(id);
    setDivider((held) =>
      nextDivider(held, {
        type: "arrived",
        entries,
        arrived,
        atEnd: following.current,
        ...dock,
      }),
    );
  }, [entries, inMain]);
  const onFollowing = useCallback((now: boolean) => {
    following.current = now;
  }, []);
  const onSent = useCallback(() => {
    setDivider((held) => nextDivider(held, { type: "sent" }));
  }, []);

  if (place === null) return OFF;

  /*
   * Named by the one rule every screen names a Bot by (`Listed.shown`): the coordinator's Bot, in the
   * new design, is the checks across Bots, never "Chief of Staff", in the driver line, Hand back and
   * the transcript's name.
   */
  const lead = listed.shown(
    input.bots.get(place.lead) ?? {
      id: place.lead,
      name: input.channel.name,
      // Not in the person's list of Bots, so no record of it: the neutral orb, never its id's colour.
      seed: null,
      finish: null,
    },
  );
  const handBackLabel = lead.checks
    ? CHECKS_SAID.handBack
    : `Hand back to ${lead.name}`;
  const chat: DrivenChat = {
    main: place.kind === "main",
    driver: driverOf(input.channel.driver),
    tookOver: input.channel.tookOver === true,
    run: input.channel.run ?? 0,
  };
  const waiting = input.waiting ?? { kind: "none" };
  const scope = sendScope(place, tagged, {
    replying: input.replying === true,
  });
  const dividerAt = dividerRow(
    divider,
    entries.map((entry) => entry.id),
    (id) => !hidden.has(id),
  );
  const title = input.channel.name;

  const takeOverNow = () => {
    void takeOver
      .takeOver()
      .then(() =>
        setAnnouncement(`You took over ${title}. You can send a message.`),
      )
      // Said above the bar, from the mutation's error.
      .catch(() => undefined);
  };

  return {
    // The finish somebody chose for the Bot, else its seed's; none for a Bot with no record here.
    finish:
      lead.seed === null
        ? undefined
        : finishAttributes(lead.seed, lead.finish)["data-finish"],
    transcriptLabel:
      place.kind === "main" ? `Chat with ${lead.name}` : `Subthread, ${title}`,
    head: transcriptHead(input.channel, entries.length === 0),
    hiddenMessages: hidden,
    ...(divider && dividerAt
      ? { divider: { at: dividerAt, label: divider.label } }
      : {}),
    onFollowing,
    onSent,
    severalAgents: true,
    onTaggedChange: setTagged,
    scope,
    taggable: (botId) => canTag(place, botId),
    aboveComposer: (
      <MainChatStack announcement={announcement}>
        {/* A take over the server refused, in its words: who drives it now is read again meanwhile. */}
        {takeOver.error && composerLocked(chat) ? (
          <p className="px-2.5 pb-2 text-destructive text-sm" role="alert">
            {failureSaid(takeOver.error)}
          </p>
        ) : null}
        {canHandBack(chat) ? (
          <HandBackDialog
            botName={lead.name}
            // The job's own name, else the subthread's, never the Bot's (`handBackWork`).
            work={handBackWork(lead.name, latestJob?.title, title) ?? ""}
            computerStep={input.computerStep === true}
            blocked={handBack.blocked}
            conversationId={input.channel.id}
            onHandedBack={() =>
              setAnnouncement(
                lead.checks
                  ? CHECKS_SAID.handedBack
                  : `${lead.name} is driving this subthread.`,
              )
            }
            onOpenChange={setHandingBack}
            open={handingBack}
            unsent={unsent}
            waiting={waiting}
          />
        ) : null}
      </MainChatStack>
    ),
    // The design's `#scopeDraft`: the box's own top line, inside its frame.
    ...(scope
      ? {
          composerHeader: <SendScopeLine bots={input.bots} scope={scope} />,
        }
      : {}),
    /*
     * Locked while its Bot drives, except for a reply to one of its requests (R58): until the server
     * accepts Take over the Bot directs the subthread, but the person can still answer what it asks,
     * in their own words too. The box is then that reply's alone (its own draft, sent by the request's
     * id); closing the reply brings the bar back. Nothing else gets round the lock.
     */
    ...(stoppedByYou(latestJob ?? undefined) ? { jobStoppedByYou: true } : {}),
    ...(heldView ? { jobHeld: heldView } : {}),
    // While the person drives, a held step waits on them: carried on only once its Bot drives again.
    ...(chat.driver === "bot" && jobAtWork(latestJob ?? undefined)
      ? { jobCarriesOn: true }
      : {}),
    ...(latestJob && ((ended && endedLabel) || endingsPlaced.length > 0)
      ? {
          jobEnded: {
            end: ended,
            label: endedLabel,
            endings: endingsPlaced,
            botId: latestJob.agentId,
          },
        }
      : {}),
    ...(composerLocked(chat) &&
    jobKeepsItsBotDriving(latestJob) &&
    input.replying !== true
      ? {
          inPlaceOfComposer: (
            <DriverBar
              bot={lead}
              computerStep={input.computerStep === true}
              onTakeOver={takeOverNow}
              {...(input.onReview &&
              waiting.kind !== "none" &&
              waiting.requestId
                ? {
                    onReview: () =>
                      waiting.requestId && input.onReview?.(waiting.requestId),
                  }
                : {})}
              pending={takeOver.pending}
              {...(job
                ? {
                    stop: {
                      name: job.title,
                      pending: stopJob.isPending,
                      onStop: () => {
                        stopJob.mutate(job.id, {
                          onSuccess: () =>
                            setAnnouncement(`You stopped ${job.title}.`),
                        });
                      },
                    },
                  }
                : {})}
              waiting={waiting}
            />
          ),
        }
      : {}),
    ...(canHandBack(chat)
      ? {
          composerMenuRows: [
            {
              id: "hand-back",
              label: handBackLabel,
              // The + says so: "Attach a file or hand back to {Bot}", as the design's does.
              named: true,
              icon: (
                <BotOrb
                  finish={lead.finish}
                  name={lead.name}
                  seed={lead.seed}
                  size={20}
                />
              ),
              onSelect: () => {
                setUnsent(handBack.unsentNow());
                setHandingBack(true);
              },
            },
          ],
        }
      : {}),
  };
}
