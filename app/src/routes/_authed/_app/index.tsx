import {
  isCancelledError,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  createFileRoute,
  Link,
  redirect,
  useNavigate,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { AgentCard } from "@/components/agents/agent-card";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import { useDraftSkipApprovals } from "@/components/approvals/skip-approvals";
import {
  Composer,
  type ComposerDraft,
  toAgentOptions,
} from "@/components/channels/composer";
import {
  heldFileOf,
  refusedHeldAttachments,
} from "@/components/channels/composer/attachments";
import type { ComposerMenuRow } from "@/components/channels/composer/message-options";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import {
  handDraftOn,
  spendDraftPicks,
  takeDraft,
} from "@/components/channels/composer/saved-draft";
import { useDraftPicks } from "@/components/channels/composer/use-draft-picks";
import { useUnsentNotice } from "@/components/channels/unsent-notice";
import { WorkingNow } from "@/components/channels/working-now";
import { BusinessLink } from "@/components/edition/business-link";
import { HomeDots } from "@/components/home/home-dots";
import { HomeField, useHomeIntro } from "@/components/home/home-field";
import { SidebarToggleBar } from "@/components/layout/sidebar-toggle";
import { HomeRecipient } from "@/components/main-chat/home-recipient";
import { useHomeMainChat } from "@/components/main-chat/use-home-main-chat";
import {
  BoxPickers,
  useNarrowBox,
} from "@/components/main-chat/use-narrow-home-box";
import { HeadSearchButton } from "@/components/navigation/head-search-button";
import { InSkinHead, useSkinHead } from "@/components/redesign-shell/head-slot";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import { buttonVariants } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { WorkspaceButton } from "@/components/workspace/workspace";
import { CHIEF_OF_STAFF_LINK, linkedBot } from "@/lib/agents/linked-bot";
import { agentListQueryOptions, isSharedWithYou } from "@/lib/agents/queries";
import { firstConversationGreeting, wroteInAny } from "@/lib/auth/greeting";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { addressedByName } from "@/lib/channels/addressed-by-name";
import { mentionLabel } from "@/lib/channels/message-box-words";
import {
  beginPendingStart,
  endPendingStart,
  type FailedStart,
  notePendingStartBot,
  onFailedStart,
  pendingStartPath,
  startDraftKey,
  stashFailedStart,
  takeFailedStart,
} from "@/lib/channels/pending-start";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { fallbackBot, useStartChannel } from "@/lib/channels/start";
import { useListedBot, useListedBots } from "@/lib/chief-of-staff/coordinator";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import {
  deploymentCapabilitiesQueryOptions,
  useAttachmentLimits,
} from "@/lib/deployment/queries";
import { editionOf } from "@/lib/edition-guard";
import { finishAttributes } from "@/lib/finish";
import { useClearWhenHoldEnds } from "@/lib/held-ends";
import { useReadOnly } from "@/lib/licence/read-only";
import {
  type Failure,
  failureOf,
  failureSaid,
  isHeld,
  loadFailure,
  unavailableSaid,
} from "@/lib/load-failure";
import { useBoxModelControl } from "@/lib/models/model-control";
import { usePickedBotModel } from "@/lib/models/run-model";
import { newId } from "@/lib/new-id";
import {
  type FirstTaskRun,
  type FirstTaskState,
  useFirstTaskHandOff,
} from "@/lib/onboarding/first-task";
import { takeInvitationLink } from "@/lib/organizations/invitation-link";
import { useAnyBotSkillCommands } from "@/lib/plugins/skill-commands";
import { loadFirstScreen } from "@/lib/route-data";
import { cn } from "@/lib/utils";

/** How many Bots the home page shows before pointing to the rest. Two rows of two. */
const EXPLORE_SHOWN = 4;

/**
 * How long the heading waits for a conversation list the loader did not have in time. Long enough
 * for a slow server or one failed read (retried once, a second later), short enough that a list that
 * never comes leaves a page without a heading only briefly.
 */
const GREETING_WAIT_MS = 2000;

/**
 * Home's heading, said once and never changed: the words a person has started reading stay.
 *
 * Whether to greet somebody's first conversation by name depends on the conversation list. The
 * loader waits for it only briefly, so when it has not come by the time the page draws, the line is
 * kept, empty, until the list answers or fails or `GREETING_WAIT_MS` passes, and the greeting is
 * chosen then. The kept line is as tall as the taller of the two greetings it could be (each is laid
 * out unseen in the same place), so the box under it never moves when the words arrive.
 */
function Greeting() {
  const { data: user } = useQuery(currentUserQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());
  const choose = () =>
    firstConversationGreeting(
      user,
      channels.isSuccess && !wroteInAny(channels.data),
    );
  // Whether the list was still on its way when the page drew, so the line has to be kept for it.
  const [waits] = useState(() => channels.isPending);
  const [greeting, setGreeting] = useState(() =>
    channels.isPending ? undefined : choose(),
  );
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setWaited(true), GREETING_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waits]);
  // Chosen in the render that sees the list settle, so no frame is drawn with the words known and
  // not yet shown.
  if (greeting === undefined && (!channels.isPending || waited))
    setGreeting(choose());
  const heading =
    "text-2xl font-semibold tracking-tight text-center text-balance";
  if (!waits) return <h1 className={heading}>{greeting}</h1>;
  const could = [
    ...new Set([
      firstConversationGreeting(user, true),
      firstConversationGreeting(user, false),
    ]),
  ];
  return (
    <div className="grid items-end justify-items-center">
      {could.map((words) => (
        <span
          aria-hidden
          className={cn(heading, "invisible [grid-area:1/1]")}
          key={words}
        >
          {words}
        </span>
      ))}
      <h1 className={cn(heading, "[grid-area:1/1]", greeting && "home-said")}>
        {greeting}
      </h1>
    </div>
  );
}

export const Route = createFileRoute("/_authed/_app/")({
  /*
   * `ask`: words to start the box with, as Teach a Bot's Try it hands over a task a Bot just learned. Only put in the
   * box: nothing is sent until the person sends it.
   *
   * `bot`: the Bot the box sends to, for good, as pressing a Bot in the Bots panel opens it. Its chip can't be taken out
   * of the box, and nothing else is offered for `@`. A Bot the person can't see is ignored, and the box is home's own.
   * A link that can't know the person's own Bot's id names it the same way for everyone (`linkedBot`):
   * `chief-of-staff` is their Chief of Staff, a built-in's install id (`general-assistant`) their own copy of it.
   *
   * Words in `ask` that speak to a Bot by name ("Chief of Staff, plan my week") go to that Bot when sent, with no
   * `@` (`pickBotFor`), as emails already sent rely on.
   */
  validateSearch: z.object({
    ask: z.string().max(2000).optional(),
    bot: z.string().max(200).optional(),
  }),
  // The edition decides whether there is an Explore section at all, so it is read before the page draws: the
  // personal edition would otherwise show Explore's skeleton and then take it away.
  beforeLoad: async ({ context, preload, location }) => {
    /*
     * Somebody who opened an invitation's link before signing in lands here once they have, and
     * is handed on to the invitation they came for (lib/organizations/invitation-link.ts). Not while
     * home is handed onboarding's first task: going on would drop the task, so the invitation is
     * kept for the next visit.
     */
    // A hover must change nothing, and the visit takes the invitation: taking it here would spend the
    // link before anybody has been taken to it.
    const handed = (location.state as FirstTaskState).firstTask;
    const holding = typeof handed === "string" && handed.trim() !== "";
    const invitationId = preload || holding ? undefined : takeInvitationLink();
    if (invitationId)
      throw redirect({
        to: "/invitations/$invitationId",
        params: { invitationId },
      });
    await editionOf(context.queryClient);
  },
  loader: ({ context }) =>
    loadFirstScreen(context.queryClient, [
      channelListQueryOptions(),
      agentListQueryOptions(),
      deploymentCapabilitiesQueryOptions(),
    ]),
  component: RouteComponent,
});

function RouteComponent() {
  const channels = useInfiniteQuery(channelListQueryOptions());
  const {
    data: agents,
    isPending: loading,
    isError: failed,
    error: agentsError,
  } = useQuery(agentListQueryOptions());
  // The one rule of which Bots a list shows (lib/chief-of-staff/coordinator.ts).
  const listed = useListedBot();
  const explore = agents?.filter(
    (agent) => isSharedWithYou(agent) && listed.shows(agent.id),
  );
  // What the box offers with `@` and sends to by default: the same rule.
  const offered = useListedBots(agents);
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const attachmentLimits = useAttachmentLimits();
  /*
   * The personal edition has nobody to share a Bot with. Its Explore lists the Bots included with
   * OpenBot, and when there are none it shows nothing: "Nobody has shared a Bot with you yet" was
   * not true of it. A Bots list that fails to load is said under the composer already.
   */
  const personal = capabilities.data?.edition === "personal";
  const { ask, bot } = useSearch({ strict: false });
  /*
   * The person's own Chief of Staff, for a link that names it (`?bot=chief-of-staff`, or words that
   * speak to it). Read only then; the sidebar reads it anyway. Reading it makes it when the person has
   * none yet, so a Bots list read before that doesn't hold it: it is read again once.
   */
  const queryClient = useQueryClient();
  const chiefOfStaff = useQuery({
    ...chiefOfStaffQueryOptions(),
    enabled: bot === CHIEF_OF_STAFF_LINK || ask !== undefined,
  });
  const chiefOfStaffBotId = chiefOfStaff.data?.chiefOfStaff?.botId;
  const rosterReadAgain = useRef(false);
  useEffect(() => {
    if (!chiefOfStaffBotId || !agents || rosterReadAgain.current) return;
    if (agents.some((agent) => agent.id === chiefOfStaffBotId)) return;
    rosterReadAgain.current = true;
    void queryClient.invalidateQueries({
      queryKey: agentListQueryOptions().queryKey,
    });
  }, [agents, chiefOfStaffBotId, queryClient]);
  /** The Bot the box is locked to (`?bot=`), from the person's own roster: a stale id is no Bot. */
  const lockedBot = linkedBot(bot, agents, chiefOfStaffBotId);
  /*
   * Where the box keeps its unsent words: home's own, and each locked Bot's box its own. One key for
   * the box and for the start that sends from it, so a sent message's words are let go: the start
   * forgot home's draft while a locked box kept its words under the Bot's, and coming back to that
   * Bot's New conversation found the message already sent still in the box.
   */
  const draftKey = lockedBot ? `home-bot-${lockedBot.id}` : "home";
  // The model and Skip approvals picked for those words, kept with them.
  const kept = useDraftPicks(draftKey);
  /**
   * The Bot named in the box before sending, with `@` or by name in its words: null while it goes to
   * the default Bot.
   */
  const [mentioned, setMentioned] = useState<string | null>(null);
  /** The Bots tagged with `@` in the box, in the new design where a tag starts a subthread. */
  const [tagged, setTagged] = useState<readonly string[]>([]);
  /** The default Bot: who a message with no `@` goes to. */
  const fallback = fallbackBot(offered);
  /*
   * In the new design, where OpenBot keeps main chats, Home sends into the picked Bot's main chat,
   * and the box says who that is (`useHomeMainChat`). Off, Home is today's.
   */
  const main = useHomeMainChat({
    agents,
    linked: lockedBot,
    fallback,
    addressed: mentioned,
    tagged,
    draftKey,
  });
  /*
   * The Bot the first message goes to when the box already says: locked to it, or named with `@`.
   * The picker shows that Bot's default, which is what the first message runs on, and only the
   * models it allows, where Bot Admin narrows it. In the new design, the Bot in the pill.
   */
  const addressed = main.on
    ? main.recipient
    : (lockedBot ??
      (mentioned
        ? agents?.find((agent) => agent.id === mentioned)
        : undefined));
  const readOnly = useReadOnly();
  // How the conversation will ask, picked before it exists and saved before its first message runs.
  const goesTo = (addressed ?? fallback)?.id;
  /*
   * A narrow Home's model and approvals, opened from the message options (+): each press asks its
   * picker to open (`openRequest`), since their own buttons have left the row (`useNarrowBox`, the
   * one rule Home and a new subthread's draft share).
   */
  const narrowBox = useNarrowBox(main.on);
  const skipApprovals = useDraftSkipApprovals(
    goesTo ? [goesTo] : [],
    kept("skipApprovals"),
    narrowBox.opens.approvals,
  );
  // The box's message is kept in its draft until its conversation has it; a suggestion has no draft.
  const typedStart = useStartChannel(draftKey, skipApprovals.choice);
  const { pending } = typedStart;
  const suggested = useStartChannel(undefined, skipApprovals.choice);
  const router = useRouter();
  const navigate = useNavigate();
  // A start that failed behind its placeholder comes back here: its words in the box, its reason
  // under it, the way a failed send always left them. Taken on mount, and again whenever one fails
  // while this page is open (somebody who came back here before it failed is looking at it).
  const [restored, setRestored] = useState(takeFailedStart);
  // Read once, as the box reads its words once: the words a link handed over (`ask`).
  const [asked] = useState(ask);
  const [restores, setRestores] = useState(0);
  /*
   * A START THAT FAILED IS SAID AS EVERY SEND THAT FAILED IS (components/channels/unsent-notice.tsx):
   * the app's notice under the box, the words back in it, and Try again pressing Send once more, which
   * gets the conversation the first try made if it made one (lib/channels/start-try.ts). It was red
   * text under the box with nothing to press, the same gap a group's send had.
   *
   * A hold stays as it was: said calmly until the organization answers again, then gone
   * (lib/held-ends.ts), with the words in the box to send again.
   */
  const unsent = useUnsentNotice(draftKey);
  const [error, setError] = useState<Failure | null>(
    restored && isHeld(restored.caught) ? restored.error : null,
  );
  useClearWhenHoldEnds(error, () =>
    setError((shown) => (shown === error ? null : shown)),
  );
  /*
   * Whether the person has typed in the box since it was last filled. A start that fails while they
   * are writing something else does not overwrite it: it stays stashed, for the next home page.
   */
  const typed = useRef(false);
  /* The message box's area, which the orb's field behind the page follows. */
  const area = useRef<HTMLDivElement>(null);
  /* All of Home, where a file let go anywhere goes to the box. */
  const page = useRef<HTMLDivElement>(null);
  const intro = useHomeIntro();
  /*
   * The placeholder's code, fetched while home is open, so Send draws it at once. It is split into
   * its own file, and fetched only on the first Send it was: until it arrived, home stood there with
   * its box emptied and nothing to say the message went, as long as a second on a slow connection.
   * A fetch that fails is tried again by the Send itself.
   */
  useEffect(() => {
    const placeholder = router.routesByPath["/start/$startId"];
    if (placeholder)
      void router.loadRouteChunk(placeholder)?.catch(() => undefined);
  }, [router]);
  /** A send or start that failed, said: calmly for a hold, else the notice with its Try again. */
  const sayFailed = useCallback(
    (caught: unknown, failure: Failure, again?: () => void) => {
      if (isHeld(caught)) {
        unsent.clear();
        setError(failure);
        return;
      }
      setError(null);
      unsent.say(caught, failure, again);
    },
    [unsent.clear, unsent.say],
  );
  /** A failed start's Try again, for a starter task whose words were never in the box. */
  const sendStarterAgain = useCallback(
    (failed: FailedStart) =>
      failed.again
        ? () => {
            const { draft, firstTaskRun } = failed.again ?? {};
            if (draft) void sendLatest.current(draft, true, firstTaskRun);
          }
        : undefined,
    [],
  );
  // The start that failed before this page was open, taken as it mounted: said once, as it opens.
  const openedOn = useRef(restored);
  useEffect(() => {
    const failed = openedOn.current;
    if (failed && !isHeld(failed.caught))
      unsent.say(failed.caught, failed.error, sendStarterAgain(failed));
  }, [unsent.say, sendStarterAgain]);
  useEffect(
    () =>
      onFailedStart(() => {
        if (typed.current) return;
        const failed = takeFailedStart();
        if (!failed) return;
        setRestored(failed);
        setRestores((count) => count + 1);
        sayFailed(failed.caught, failed.error, sendStarterAgain(failed));
      }),
    [sayFailed, sendStarterAgain],
  );

  /*
   * Every skill any of the person's Bots offers. The menu offers them all, and sending one with no
   * `@` goes to the default Bot when it has it, else the first Bot that does (`pickBotFor`).
   * Without this the box fell back to a placeholder command no Bot has.
   */
  const { commands: skillCommands, botsFor } = useAnyBotSkillCommands(
    agents?.map((agent) => agent.id) ?? [],
  );
  /** The Bot the box's words speak to by name, which a send with no `@` goes to (`pickBotFor`). */
  const namedByWords = (text: string) => {
    const named = addressedByName(text, agents);
    return named.kind === "one" ? named.bot.id : null;
  };
  /*
   * The model and thinking effort to run on, picked before OpenBot has picked the Bot. It starts on
   * the catalogue's default, or on the Bot's own when the box already names one, and is saved with the conversation the Bot answers in, before the first
   * message runs, as `/channel/new` saves it.
   */
  // The one rule every box shares (`useBoxModelControl`); a Bot not named yet takes the pick.
  const modelControl = useBoxModelControl(addressed ?? null, {
    botId: addressed?.id,
  });
  const models = modelControl.models;
  const draftModel = usePickedBotModel(
    models.data,
    agents,
    addressed,
    kept("model"),
  );
  const { pickFor } = draftModel;
  /*
   * THE DESIGN'S NARROW HOME: the pill takes the row, and the model and approvals leave it for the
   * message options, where "options that no longer fit move" (prototype, its `extras` menu and
   * `@container (max-width:588px)`). Their buttons stay in the box, unseen, for their menus to open
   * from (message-box.css `home-pickers`).
   */
  const modelOffered = modelControl.control !== null;
  const narrowRows: ComposerMenuRow[] = narrowBox.rows({
    model: modelOffered,
    approvals: Boolean(skipApprovals.picker),
  });

  /**
   * Pick the Bot and make the channel behind the placeholder `pendingId`.
   *
   * A channel is pinned to one coworker for the life of its thread, so the coworker is chosen now,
   * before it is created. An `@` is an explicit choice and is honoured as-is. With no `@`, the
   * message goes to the default Bot the hint names, with no request and no model call first.
   *
   * Runs on after this page has unmounted, which is the point. A failure goes back to the home
   * composer with the words and the reason, and the person is taken there only if they are still
   * looking at the placeholder; otherwise the next home page they open shows it.
   *
   * A starter task starts the same way, from its own click. It was never typed in the box, so the
   * box keeps whatever the person had written there, and a failure puts back only its reason.
   */
  const startBehind = async (
    pendingId: string,
    draft: ComposerDraft,
    starter = false,
    firstTaskRun?: FirstTaskRun,
  ) => {
    const { startChosen, startPicked } = starter ? suggested : typedStart;
    // A `/` skill stays at the start of the words, where the server finds it and gives the Bot its
    // instructions, only if the Bot holds it (the server).
    try {
      if (draft.agentId) {
        // Recorded and started as one sequence, shared with `/channel/new`: the person already
        // decided, and the trail has to say so wherever they decided it.
        const { pick, notUsed } = await pickFor(draft.agentId);
        await startChosen(
          draft.agentId,
          draft.text,
          pick,
          pendingId,
          draft.attachments,
          firstTaskRun,
        );
        if (starter) spendDraftPicks(draftKey);
        notUsed?.();
        return;
      }
      // The default Bot, as for a new conversation started with nobody in To:.
      await startPicked({
        text: draft.text,
        skills: draft.commandIds,
        roster: agents,
        botsFor,
        files: draft.attachments,
        pendingId,
        pickFor,
        // The placeholder shows the Bot from here, while the conversation is still being made.
        onPicked: (agentId) => notePendingStartBot(pendingId, agentId),
      });
    } catch (caught) {
      /*
       * What was typed in the placeholder's box while the Bot was picked comes back too: after the
       * message it followed, or, for a starter task (whose words were never in the box), into the
       * box's own draft, after whatever the person had written there.
       */
      if (starter) handDraftOn(startDraftKey(pendingId), draftKey);
      const after = starter
        ? { text: "", files: [] }
        : await takeDraft(startDraftKey(pendingId));
      stashFailedStart(
        starter
          ? {
              text: "",
              error: failureOf(caught, "Couldn't start that task. Try again."),
              caught,
              // Its words were never in the box: Try again sends them itself.
              again: { draft, ...(firstTaskRun ? { firstTaskRun } : {}) },
            }
          : {
              text: [draft.text, after.text].filter(Boolean).join("\n\n"),
              caught,
              error: failureOf(
                caught,
                "Couldn't start the conversation. Try again.",
              ),
              // Every file but one the server refused, whose sentence is the error.
              files: [
                ...draft.attachments
                  .filter(
                    (attachment) =>
                      !refusedHeldAttachments(caught).has(attachment.id),
                  )
                  .map(heldFileOf)
                  .filter((file) => file !== undefined),
                ...after.files,
              ],
            },
      );
      if (router.state.location.pathname === pendingStartPath(pendingId))
        await navigate({ replace: true, to: "/" });
    } finally {
      endPendingStart(pendingId);
    }
  };

  /**
   * The conversation opens NOW, as a placeholder showing the message under the "Thinking" line, and
   * the Bot is picked and the channel made behind it; see `pending-start.ts`. Waiting here for both
   * is what kept send looking dead for seconds.
   */
  const send = async (
    draft: ComposerDraft,
    starter = false,
    firstTaskRun?: FirstTaskRun,
  ) => {
    setError(null);
    unsent.clear();
    if (main.on) {
      // Into the Bot's main chat, which opens once it has the message (`useHomeMainChat`).
      try {
        await main.send(
          draft,
          { pickFor, skipApprovals: skipApprovals.choice },
          firstTaskRun,
          // Onboarding's first task names its Bot; the box's own sends go where the pill says.
          firstTaskRun ? (draft.agentId ?? undefined) : undefined,
        );
        if (starter) spendDraftPicks(draftKey);
      } catch (caught) {
        // A different visit owns the screen. Leave the submitted draft with its own box.
        if (isCancelledError(caught)) {
          if (!starter && !firstTaskRun) throw caught;
          return;
        }
        const failure = failureOf(
          caught,
          starter
            ? "Couldn't start that task. Try again."
            : "Couldn't send your message. Try again.",
        );
        // A starter task's words were never in the box: Try again sends them itself. Onboarding's
        // are put in the box below, and Try again sends the box.
        sayFailed(
          caught,
          failure,
          starter ? () => void send(draft, true, firstTaskRun) : undefined,
        );
        // Words the box sent come back to it by themselves; onboarding's were never in it.
        if (firstTaskRun) {
          setRestored({ text: draft.text, error: failure, caught });
          setRestores((count) => count + 1);
        } else if (!starter) throw caught;
      }
      return;
    }
    const pendingId = newId();
    beginPendingStart(pendingId, {
      text: draft.text,
      agentId: draft.agentId,
    });
    await navigate({
      params: { startId: pendingId },
      to: "/start/$startId",
    });
    void startBehind(pendingId, draft, starter, firstTaskRun);
  };
  // This render's send, for a Try again said by an effect set up as the page opened.
  const sendLatest = useRef(send);
  sendLatest.current = send;

  /*
   * The words onboarding's last step handed over in router state (`useFirstTaskHandOff`): sent once,
   * to the Bot the step showed for them, as words typed in the box are. So a start that fails puts
   * them back in the box with the reason, as the spec has it, where a starter task's failure puts
   * back only its reason.
   *
   * Only to a Bot home offers (`offered`: in the new design never the coordinator), and only once it
   * is known which those are: a Bot the person can no longer use, or none handed over (a step from
   * before this was carried), goes to the Bot the starter tasks are offered for instead.
   */
  // A skin's bar over Home holds its head tools (head-slot.tsx).
  const skinHead = useSkinHead();
  const starterBot = main.on ? main.recipient : (lockedBot ?? fallback);
  useFirstTaskHandOff(
    (text, run, picked) => {
      const to =
        (picked ? offered?.find((agent) => agent.id === picked) : undefined) ??
        starterBot;
      if (!to) return;
      void send(
        {
          text,
          commandIds: [],
          attachments: [],
          agentId: to.id,
          isEmpty: false,
        },
        false,
        run,
      );
    },
    starterBot !== undefined && offered !== undefined,
  );

  return (
    // All of Home takes a dropped file, as the box does (`dropArea`).
    <div
      className={cn(
        "relative flex flex-1 min-h-0 w-full flex-col",
        main.on && "isolate",
      )}
      data-home-dots={main.on ? "" : undefined}
      ref={page}
    >
      {/*
       * The new design's field: two sparse rings of dots round the box, over the whole page and
       * under everything on it (`HomeDots`). Today's orb field is drawn inside the scroll below.
       */}
      {main.on ? <HomeDots area={area} holder={page} /> : null}
      {/*
       * The toggle bar floats over the top of the scrolling area rather than above it, so the
       * orb's field runs to the pane's top edge. Drawn above it, the field stopped 80px down
       * with a hard edge.
       */}
      {skinHead.element ? (
        // Under a skin's bar, Workspace and Search are in it: one bar, never a second row under it.
        <InSkinHead>
          <WorkspaceButton />
          <HeadSearchButton />
        </InSkinHead>
      ) : (
        <div className="absolute inset-x-0 top-0 z-10">
          <SidebarToggleBar>
            {/* In the new design OpenBot for Business is in the account menu (rail-footer.tsx). */}
            {main.on ? null : <BusinessLink />}
            {/*
             * The new design's Workspace (`#workspaceButton`) and corner Search (`#homeSearch`);
             * nothing in today's design.
             */}
            <WorkspaceButton />
            <HeadSearchButton />
          </SidebarToggleBar>
        </div>
      )}
      {/*
       * Home scrolls inside the pane, so a long Explore list can be reached. The gutter is kept on
       * both sides from the first paint: where a scrollbar takes width (Windows, OpenBot Desktop's
       * WebView2), one that appears once a list arrives would otherwise nudge the centred heading
       * and box sideways. The top padding is the bar's 48px, the 32px gap that was under it and
       * the 16px the other sides have. The bottom padding is the top's plus what stands above the
       * box, the heading's line and the hint's with the gaps around them (32 + 8 + 20 + 48px), so
       * the box itself sits in the middle of the page. Explore Bots hangs in that room below it, so
       * nothing that arrives there can move the heading or the box.
       */}
      <div
        className={cn(
          "relative isolate flex-1 min-h-0 overflow-y-auto [scrollbar-gutter:stable_both-edges] flex flex-col items-center w-full px-4 phone:px-[16px] pt-24",
          // In the new design only the lockup stands above the box, so the box sits just below the
          // middle, as the design's Home has it.
          main.on ? "pb-24" : "pb-51",
          intro && "home-intro",
        )}
      >
        {/* OpenBot's orb, spread out behind the message box. On the first Home of a visit it
            draws itself in while the heading, the box and Explore Bots rise in (styles.css). */}
        {main.on ? null : <HomeField area={area} intro={intro} />}
        {/* No product-name label above the greeting: the sidebar already names the product, and a
            second heading over the first made the page open on a word that says nothing. */}
        {/* Only the heading, the hint and the box are centred in the column, by auto margins rather
            than justify-content: safe, which older WebKit drops. The hint keeps its line from the
            first paint. What arrives later, the error lines and Explore Bots, hangs below the box
            without taking part in the centring, so none of it can move them. When the window is
            shorter than this group the margins collapse to nothing and the heading stays
            reachable. */}
        <div className="relative my-auto flex w-full flex-col items-center">
          <div className="flex flex-col items-center" data-intro="heading">
            {/*
             * In the new design Home is the lockup and the box (HANDOFF "Home"): OpenBot's mark and
             * name. The greeting for a first conversation is in the Bot's empty main chat
             * (`FirstGreeting`).
             */}
            {main.on ? (
              <h1 className="home-lockup">
                <OpenBotOrb size="var(--home-mark)" />
                OpenBot
              </h1>
            ) : (
              <Greeting />
            )}
          </div>
          {/*
           * The hint is the heading's second line, and rises in with the box it is about: one element
           * with it, so on a first visit it can never show before the box does.
           */}
          <div className="mt-2 flex w-full max-w-3xl flex-col" data-intro="box">
            {/* Short enough for one line on a phone in Inter (308px of the 328px a 390px window leaves
                it), so the face arriving can't wrap it and move the heading. */}
            {/*
             * In the page from the first paint and invisible until there is a Bot to send to, so its
             * arrival moves nothing. Said out loud: a message that silently reaches somebody you did
             * not choose is the kind of surprise that costs trust the first time it happens. It
             * names the default Bot, who a message with no `@` goes to. One line, cut short rather
             * than wrapped, so a long name can't move the heading. Not said with a Bot in the box
             * for good: that Bot answers everything there. Words that speak to a Bot by name, or
             * its `@`, change who it names: the Bot the message will go to. Nor while OpenBot is
             * read-only: nobody answers then, and the box says why.
             */}
            {/* In the new design the pill in the box says who it goes to, and there is no line. */}
            {main.on ? null : (
              <p
                className={cn(
                  "w-full truncate text-sm font-light text-muted-foreground text-center",
                  (!fallback || lockedBot || readOnly) && "invisible",
                )}
                data-answers={
                  readOnly ? undefined : (addressed ?? fallback)?.id
                }
              >
                {(addressed ?? fallback)?.name ?? "Your Bot"} answers. Type @ to
                choose.
              </p>
            )}
            {/* The starter tasks start at the box's left edge, over its first word. */}
            <div
              // In the new design the box sits just under the lockup, with no hint between.
              className={cn("flex flex-col", main.on ? "mt-6" : "mt-12")}
              ref={area}
              onKeyDownCapture={() => {
                typed.current = true;
              }}
              onPasteCapture={() => {
                typed.current = true;
              }}
              // In the new design the box takes the colours of the Bot it sends to.
              {...(main.on && main.recipient
                ? finishAttributes(
                    main.recipient.avatarSeed,
                    main.recipient.finish,
                  )
                : {})}
            >
              {/* In the new design the starter tasks are in the Bot's empty main chat, not here. */}
              {main.on ? null : (
                <StarterSuggestions
                  bot={starterBot}
                  disabled={pending || suggested.pending || main.sending}
                  onSelect={async (message) => {
                    const to = starterBot;
                    if (!to) return;
                    // Sent as a message written in the box is, to the Bot the tasks are offered for.
                    await send(
                      {
                        text: message,
                        commandIds: [],
                        attachments: [],
                        agentId: to.id,
                        isEmpty: false,
                      },
                      true,
                    );
                  }}
                />
              )}
              <Composer
                // Locked to a Bot, `@` offers that Bot alone: it is who every message here goes to.
                // In the new design the pill says who it goes to, and `@` tags another Bot into a
                // subthread of that Bot's main chat, so it offers every Bot but that one.
                agents={toAgentOptions(
                  main.on
                    ? offered?.filter(
                        (agent) => agent.id !== main.recipient?.id,
                      )
                    : lockedBot
                      ? [lockedBot]
                      : offered,
                )}
                lockedAgent={
                  lockedBot && !main.on
                    ? toAgentOptions([lockedBot])[0]
                    : undefined
                }
                {...(main.on
                  ? {
                      severalAgents: true,
                      onTaggedChange: setTagged,
                      // The design's @ beside + (`#tagBot`), named as it is off a chat: Mention a Bot.
                      mentionButton: true,
                      mentionLabel: mentionLabel("other"),
                      header: main.scopeLine,
                      spinsWhileSending: true,
                      menuRows: narrowRows,
                      ...(main.recipient
                        ? {
                            recipient: (
                              <HomeRecipient
                                bots={main.bots}
                                current={main.recipient}
                                disabled={readOnly || main.sending}
                                onChoose={main.choose}
                              />
                            ),
                          }
                        : {}),
                    }
                  : {})}
                // Pressing a Bot in the Bots panel opens this box for it to write to: the caret is in
                // it, after the Bot's chip, as a conversation's box has it when the conversation opens.
                autoFocus={lockedBot !== undefined}
                // Typing anywhere on Home writes here, as on ChatGPT's home.
                takesPageTyping
                commands={skillCommands}
                // As wide as a conversation's box (`transcriptColumn`), so it keeps its width once sent.
                className="w-full max-w-3xl"
                // The new design draws Home's box on its own glass.
                glass="home"
                disabled={!fallback}
                // The box reads its words once, when it mounts; a start that fails while this page is
                // open is a new box with them in it, and so is a box for another Bot.
                key={`${restores}:${lockedBot?.id ?? ""}`}
                // Files wait in the box until the message has a conversation to go to; see `startBehind`.
                holdsFilesUntilSent
                dropArea={page}
                // An unsent first message stays in the box when somebody looks elsewhere: each Bot's
                // box keeps its own.
                draftKey={draftKey}
                // Try again on a start that failed presses this box's Send (`useUnsentNotice`).
                sendAgainKey={draftKey}
                attachmentLimits={attachmentLimits}
                onAddressedChange={setMentioned}
                {...(lockedBot ? {} : { addressedByWords: namedByWords })}
                modelPicker={
                  // Unseen on a narrow Home, where the message options open them (`narrowRows`).
                  <BoxPickers box={narrowBox}>
                    <ModelPicker
                      // None for a Bot on a model of its own; Auto alone where one model is all there is.
                      autoOnly={modelControl.autoOnly}
                      catalogue={modelControl.catalogue}
                      defaultModel={draftModel.defaultModel}
                      defaultPick={draftModel.defaultPick}
                      disabled={!fallback}
                      onChange={draftModel.choose}
                      openRequest={narrowBox.opens.model}
                      value={draftModel.value}
                    />
                    {skipApprovals.picker}
                  </BoxPickers>
                }
                {...(restored
                  ? {
                      initialValue: restored.text,
                      ...(restored.files
                        ? { initialFiles: restored.files }
                        : {}),
                    }
                  : asked
                    ? { initialValue: asked, autoFocus: true }
                    : {})}
                onSubmit={(draft) => send(draft)}
              />
            </div>
          </div>
          <div className="absolute inset-x-0 top-full flex flex-col items-center pb-8">
            {/* What went wrong rises in with the box it is about; Explore below carries its own rise. */}
            <div
              className="flex w-full flex-col items-center"
              data-intro="hint"
            >
              {error ? (
                <p
                  className="mt-2 w-full max-w-3xl text-sm text-destructive"
                  role="alert"
                >
                  {failureSaid(error)}
                </p>
              ) : unsent.notice ? (
                // A start or send that failed: the app's notice, with Try again where it can pass.
                <div className="mt-2 w-full max-w-3xl">{unsent.notice}</div>
              ) : failed && agents === undefined ? (
                // The composer above is `disabled={!fallback}`, and a failed query does not by
                // itself mean `fallback` is undefined: TanStack Query keeps its last good `data`
                // across a failed background refetch, and `!fallback` alone is also true of a query
                // that loaded successfully and genuinely returned zero agents — a case where nobody
                // failed to load anything. `agents === undefined` is the one condition that is only
                // true when the query has never once returned successfully, so this alert can only
                // ever claim a load failure while that is actually what happened.
                <p
                  className="mt-2 w-full max-w-3xl text-sm text-destructive"
                  role="alert"
                >
                  {loadFailure(
                    agentsError,
                    "Couldn't load your Bots, so there's no one to send this to. Try again in a moment.",
                  )}
                </p>
              ) : null}
            </div>
            {/*
             * Up to four Bots, as cards that fill the column: two to a row where the column has room
             * for two, measured on the column itself, since a skin's column can be a phone's width on
             * a wide window. A teaser under the composer, not the place to browse: the rest are one
             * "All Bots" away. Explore hangs below the centred heading and box, so none of its states
             * can move them. The cards are 8px apart, as neighbouring cards are everywhere. The
             * skeleton and the list take at least h-58, the room two rows of cards and the gap between
             * them need, so a skeleton gives way to a list no shorter than it.
             */}
            {/*
             * In the new design Home is the box alone. With no Bot to send to, one next step: Explore
             * Bots, on the Bots page, where New Bot is too (HANDOFF "Home", step 1). The cards stay on
             * the Bots page and in the command palette.
             */}
            {main.on ? (
              agents?.length === 0 ? (
                <div className="mt-6 flex justify-center" data-intro="explore">
                  <Link
                    className={buttonVariants({ variant: "outline" })}
                    to="/bots"
                  >
                    Explore Bots
                  </Link>
                </div>
              ) : null
            ) : (
              <div
                className="@container mt-12 w-full max-w-3xl"
                data-intro="explore"
              >
                {!personal && (loading || capabilities.isPending) ? (
                  <>
                    <h2 className="font-semibold text-xl">Explore Bots</h2>
                    <Skeleton className="mt-5 h-58" />
                  </>
                ) : explore?.length ? (
                  // Wins over `failed`: a failed background refetch does not clear TanStack Query's
                  // cached `data`, so a stale list here beats an error card claiming there is
                  // nothing to explore, which would be false while this list is still populated.
                  <section aria-labelledby="explore-agents-heading">
                    <div className="flex flex-row items-baseline justify-between gap-4">
                      <h2
                        id="explore-agents-heading"
                        className="font-semibold text-xl"
                      >
                        Explore Bots
                      </h2>
                      {explore.length > EXPLORE_SHOWN ? (
                        // A link drawn as the link button: a `Button` would make it `role="button"`.
                        <Link
                          className={cn(
                            buttonVariants({ variant: "link" }),
                            "h-auto px-0",
                          )}
                          to="/bots"
                        >
                          All Bots
                        </Link>
                      ) : null}
                    </div>
                    <ul className="mt-5 grid min-h-58 grid-cols-1 content-start gap-2 @xl:grid-cols-2">
                      {explore.slice(0, EXPLORE_SHOWN).map((agent) => (
                        <li className="min-w-0" key={agent.id}>
                          <Link search={{ agent: agent.id }} to="/channel/new">
                            <AgentCard agent={agent} appearance="row" />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : personal ? null : failed &&
                  agents === undefined &&
                  isHeld(agentsError) &&
                  !error ? (
                  // OpenBot holding off (a move, a brief outage) is said once, under the composer, and
                  // the list fills in by itself when it is back (lib/load-failure.tsx). Saying the same
                  // sentence here again read as two things wrong.
                  <>
                    <h2 className="font-semibold text-xl">Explore Bots</h2>
                    <Skeleton className="mt-5 h-58" />
                  </>
                ) : failed && agents === undefined ? (
                  // `agents === undefined` narrows this to "the query has never once returned
                  // successfully" — not merely "the last request errored". `?.length` alone can't
                  // tell that apart from a slice that loaded and is genuinely empty: TanStack Query
                  // never clears `data` on a failed background refetch, so once the query has
                  // resolved even one response, `agents` stays defined and `explore`'s emptiness is a
                  // fact about that response, not a symptom of the failure. Rendering the destructive
                  // card there would say the opposite of what a populated composer beside it (still
                  // working off that same, successfully loaded `agents`) proves.
                  <>
                    <h2 className="font-semibold text-xl">Explore Bots</h2>
                    <Empty
                      className={
                        // OpenBot holding off for now is not a failure (lib/load-failure.tsx).
                        unavailableSaid(agentsError)
                          ? "mt-5 h-58 border border-dashed"
                          : "mt-5 h-58 border border-dashed border-destructive"
                      }
                    >
                      <EmptyHeader>
                        <EmptyTitle
                          className={
                            unavailableSaid(agentsError)
                              ? "text-muted-foreground"
                              : "text-destructive"
                          }
                        >
                          {loadFailure(
                            agentsError,
                            "Couldn't load the Bots shared with you. Try again in a moment.",
                          )}
                        </EmptyTitle>
                      </EmptyHeader>
                    </Empty>
                  </>
                ) : (
                  // Reached both when the query never failed and `explore` is genuinely empty, and
                  // when it failed but `agents` is defined — a loaded, empty slice either way. Same
                  // plain copy for both: an empty roster is a fact, not an error. One line under the
                  // box, with no heading and no frame: there is nothing to explore yet.
                  <p className="text-center text-sm text-muted-foreground">
                    Nobody has shared a Bot with you yet.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      {/* A Bot already working somewhere, and the way to it. Nothing while every Bot is idle. */}
      {/* In the new design the rail's working dots and the Inbox say what is working, not a bar. */}
      {main.on ? null : <WorkingNow channels={channels.data} />}
    </div>
  );
}
