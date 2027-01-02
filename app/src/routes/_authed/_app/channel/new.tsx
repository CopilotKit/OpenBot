import type { Message } from "@ag-ui/core";
import {
  SHARED_NOTE,
  startedFromLine,
} from "@openbot/shared/new-conversation-words";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { NewBotSheet } from "@/components/agents/new-bot-sheet";
import { useDraftSkipApprovals } from "@/components/approvals/skip-approvals";
import {
  canSend,
  type PersonRecipient,
  type Recipient,
  startsGroup,
  startsShared,
} from "@/components/channels/compose-state";
import {
  type ComposerDraft,
  toAgentOptions,
} from "@/components/channels/composer";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import {
  forgetSendingDraft,
  keepDraftPicks,
  readDraftPicks,
  rememberSendingDraft,
  sendingDraftLeftBehind,
} from "@/components/channels/composer/saved-draft";
import { useDraftPicks } from "@/components/channels/composer/use-draft-picks";
import { ConversationView } from "@/components/channels/conversation-view";
import { ToField } from "@/components/channels/to-field";
import { seedMessage } from "@/components/channels/transcript-messages";
import { useUnsentNotice } from "@/components/channels/unsent-notice";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import { Button } from "@/components/ui/button";
import {
  type AgentProfile,
  agentListQueryOptions,
  agentQueryOptions,
} from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { takesNoModelChoice } from "@/lib/bot-agents/queries";
import { fallbackBot, useStartChannel } from "@/lib/channels/start";
import { useStartedFrom } from "@/lib/channels/started-from";
import { useListedBots } from "@/lib/chief-of-staff/coordinator";
import {
  useAttachmentLimits,
  useSharedConversationsStart,
} from "@/lib/deployment/queries";
import {
  type Failure,
  failureOf,
  failureSaid,
  isHeld,
  loadFailure,
} from "@/lib/load-failure";
import { useBoxModelControl } from "@/lib/models/model-control";
import { useDraftModel, usePickedBotModel } from "@/lib/models/run-model";
import { findBotOrganization } from "@/lib/organizations/link-organization";
import {
  useAnyBotSkillCommands,
  useSkillCommands,
} from "@/lib/plugins/skill-commands";
import { searchTextEntry } from "@/lib/search-text";
import { newId } from "../../../../lib/new-id";

/**
 * Creates the conversation on first send. One Bot in the To: field is an ordinary channel; two or
 * more are a group, answering in the order they were picked. The first Bot stays in the URL so
 * profile links and reloads preserve the pending recipient without creating an empty channel.
 */
/** What the API's `getBot` answers for a Bot this person cannot see. */
const AGENT_NOT_FOUND = "Couldn't find that Bot.";

/** The name new conversations keep a Send still making its conversation under (`saved-draft.ts`). */
const SENDING_FROM = "new";

/** Said when a draft holding files is sent to two or more Bots. */
const GROUP_TAKES_NO_FILES =
  "A conversation with more than one Bot can't take files yet. Remove them to send.";

/** Said when a shared conversation's first message names no Bot and To: holds none. */
const SHARED_NEEDS_A_BOT =
  "Add a Bot to To:, or start your message with @ and a Bot's name.";

export const Route = createFileRoute("/_authed/_app/channel/new")({
  staticData: { arrival: "conversation" },
  /*
   * The pending recipient's id, read as text whatever the router parsed it into (`searchText`):
   * search values are JSON-parsed, so a Bot id made of digits would otherwise arrive as a number
   * and the link would open an empty composer instead of the one it names.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): { agent?: string; organization?: string; from?: string } => ({
    ...searchTextEntry("agent", search.agent),
    /*
     * The group or conversation a shared conversation is started from (its People's Start a shared
     * conversation, or a conversation's Add people): To: starts with its people and Bots, and it
     * stays as it is.
     */
    ...searchTextEntry("from", search.from),
    /*
     * The organization a Bot's link names, left here by the signed-in gate only when it is not one
     * of the person's (lib/organizations/link-organization.ts), so the page can say so.
     */
    ...searchTextEntry("organization", search.organization),
  }),
  /*
   * Which new conversation this is. Every arrival here that this page did not make itself is a
   * fresh one: the + button (pressed once or many times), a Bot's profile link, Back to an earlier
   * draft. Each is given its own id here, in history state. The page's own navigations (a Bot
   * picked or removed, a Bot made from the picker) carry the id forward, so they keep the draft
   * they belong to.
   *
   * WHY NOT JUST THE URL: the picked Bots and the typed message live in this page, not the URL, and
   * a second visit to the same route does not remount it. Pressing + while a Bot was already picked
   * dropped `?agent=` from the URL but left the Bot in To: and the message in the box, so the screen
   * and the URL disagreed and a reload changed who the message would go to.
   *
   * WHY NOT THE HISTORY ENTRY'S OWN KEY: the router makes no history entry for a navigation to the
   * location it is already on. A second press of + on an untouched new conversation was exactly
   * that, so nothing remounted, and the first press had already closed the To: picker as a click
   * outside it and left focus on +. An arrival without an id is now always a different location
   * from one with an id, so every press is a new entry and a fresh page.
   *
   * WHY CONTEXT AND NOT THE LOCATION: the router publishes a new location before the route's search
   * catches up, so a page keyed on the location remounted once with the new key and the old
   * `?agent=`, and handed the caret to the composer. Context commits with the search.
   */
  beforeLoad: async ({ location, context, preload, search }) => {
    const composition = location.state.newConversation;
    if (!composition) {
      /*
       * A Bot link from before links named the Bot's organization opens in the organization of the
       * person's where the server lets them open it, when that is not the one they work in
       * (lib/organizations/link-organization.ts). On arrival only, and never on a hover.
       */
      if (!preload && search.agent && !search.organization)
        await findBotOrganization(context.queryClient, search.agent).catch(
          () => undefined,
        );
      throw redirect({
        replace: true,
        search: location.search,
        state: ownedBy(newId()),
        to: "/channel/new",
      });
    }
    return { composition };
  },
  component: RouteComponent,
});

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** Set by `/channel/new` on its own navigations: which new conversation they belong to. */
    newConversation?: string;
  }
}

/** The Bots of these that the person can use, in their order: the roster is permission-filtered. */
function usableBots(
  ids: readonly string[],
  profiles: readonly AgentProfile[] | undefined,
): AgentProfile[] {
  return ids.flatMap((id) => {
    const profile = profiles?.find((one) => one.id === id);
    return profile ? [profile] : [];
  });
}

/** History state marking a navigation as this page's own. */
function ownedBy(composition: string) {
  return { newConversation: composition };
}

function RouteComponent() {
  const { composition } = Route.useRouteContext();
  return <NewConversation composition={composition} key={composition} />;
}

function NewConversation({ composition }: { composition: string }) {
  const { agent, organization: linkOrganization, from } = Route.useSearch();
  const queryClient = useQueryClient();
  const [creatingBot, setCreatingBot] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const navigate = Route.useNavigate();
  /*
   * Where this page's unsent message is kept. Its own, unless a page before it died while its Send
   * was still making the conversation: those words open here, so they are never left where no page
   * looks. The box's message is kept there until its conversation has it.
   */
  const [draftKey] = useState(
    () => sendingDraftLeftBehind(SENDING_FROM) ?? `new:${composition}`,
  );
  // The model, Skip approvals and To: picked for that message, kept with it.
  const kept = useDraftPicks(draftKey);
  /** To: as it was left. A link that names another Bot is a choice made since, and wins. */
  const [leftTo] = useState(() => {
    const { to } = readDraftPicks(draftKey);
    return to && (!agent || to.botIds[0] === agent) ? to : undefined;
  });
  const {
    data: profiles,
    isFetched: rosterAnswered,
    isFetching: readingRoster,
    refetch: retryRoster,
    error: rosterFailure,
  } = useQuery(agentListQueryOptions());
  /**
   * The Bots this page offers, in To:, with `@` and as the fallback: never the coordinator's in the
   * new design (the one rule every list reads). A link that names it still opens it.
   */
  const offered = useListedBots(profiles);
  /** Who OpenBot can send to when nobody is in To:. Undefined only when the person has no Bot. */
  const fallback = fallbackBot(offered);
  const [error, setError] = useState<Failure | null>(null);
  /*
   * A first message that wasn't sent: the app's notice over the box, with Try again, as a
   * conversation says it (lib/channels/unsent.ts). A suggestion's words were never in the box, so its
   * Try again sends them itself (`sentOffBox`).
   */
  const unsent = useUnsentNotice(draftKey);
  const sentOffBox = useRef<ComposerDraft | null>(null);
  /** `words`: this screen's own sentence for it, as it always said it. */
  const sayUnsent = (caught: unknown, words: string) => {
    const draft = sentOffBox.current;
    unsent.say(
      caught,
      failureOf(caught, words),
      draft ? () => void submit(draft, true).catch(() => undefined) : undefined,
    );
  };
  /** Enter or Send was pressed with no Bot to send to at all. Said until a Bot is chosen. */
  const [askedForBot, setAskedForBot] = useState(false);
  const pickerInput = useRef<HTMLInputElement>(null);
  // Optimistic seed shown before the first channel record exists.
  const [sent, setSent] = useState<Message | null>(null);

  // Stale or private `?agent=` values are ignored because the roster is permission-filtered.
  const listed = profiles?.find((profile) => profile.id === agent);
  /**
   * Hidden coworkers are omitted from the roster but may still be valid recipients from a profile
   * link, so fetch the URL-selected coworker when it is absent from the visible list.
   */
  const {
    data: fetched,
    isError: detailError,
    error: detailFailure,
    isPending: detailPending,
  } = useQuery({
    ...agentQueryOptions(agent ?? ""),
    enabled: Boolean(agent) && profiles !== undefined && !listed,
    retry: false,
  });
  /*
   * The URL names a recipient up front (a Bot's own Message link). Without one, To: starts empty
   * and closed, and the caret is in the message, as on home: the message goes to the default Bot
   * (`startPicked`, home's own path), and To: is there for choosing one or more yourself. Asking who every conversation was for, with the menu open, was a question most
   * people did not need to answer.
   *
   * Nobody is put in To: on the person's behalf. A Bot picked for them there was one they had to
   * notice and remove; To: names the default Bot instead.
   *
   * FOUND ON WINDOWS: a message typed with nobody in To: once went nowhere. It now goes to the
   * default Bot, and a failed start keeps it in the box with the reason. With no Bot at all to
   * pick, Send keeps the message, says "Choose a Bot first." and opens To:, which offers New Bot.
   */
  const chosen = listed ?? (fetched?.id === agent ? fetched : undefined);
  const needsUrlAgentDetail =
    Boolean(agent) && profiles !== undefined && !listed;
  const waitingForUrlAgent =
    needsUrlAgentDetail && detailPending && !detailError;
  const urlAgentDetailFailed = needsUrlAgentDetail && detailError && !fetched;
  const loadError =
    rosterAnswered && profiles === undefined
      ? loadFailure(
          rosterFailure,
          "Couldn't load your Bots. Try again in a moment.",
        )
      : urlAgentDetailFailed
        ? /*
           * The server's 404 sentence (agents/routes.ts `mapStoreError`) means this person cannot see
           * the Bot: a shared Team Bot link lands here once it is unpublished or undescribed. Any
           * other failure is a load that can be retried, and says so.
           */
          detailFailure?.message === AGENT_NOT_FOUND
          ? linkOrganization
            ? /*
               * The link names the organization the Bot is in, and the person isn't in it: being
               * shared a Bot isn't joining its organization, as on ChatGPT and Claude, where a
               * workspace's GPT or project is shared with its members only.
               */
              "This Bot is in an organization you're not in. Ask whoever sent the link to invite you."
            : "This Bot isn't available to you. It may be unpublished or not shared with you."
          : loadFailure(
              detailFailure,
              "Couldn't load that Bot. Try again in a moment.",
            )
        : null;
  /** Bots picked in the To: field, in the order they will answer; the URL's Bot until one is picked. */
  const [picked, setPicked] = useState<AgentProfile[] | null>(null);
  const selected =
    picked ??
    (leftTo
      ? usableBots(leftTo.botIds, [
          ...(profiles ?? []),
          // A Bot the URL names may be hidden from the list and still be theirs to message.
          ...(chosen && !listed ? [chosen] : []),
        ])
      : chosen
        ? [chosen]
        : []);
  const recipients: Recipient[] = selected.map((profile) => ({
    id: profile.id,
    name: profile.name,
  }));
  const group = startsGroup(recipients);
  /** People picked to start with, which makes it a shared conversation where that is offered. */
  const [people, setPeople] = useState<PersonRecipient[]>(leftTo?.people ?? []);
  // The URL carries the first Bot through a reload; the others and the people are kept here.
  useEffect(() => {
    if (picked)
      keepDraftPicks(draftKey, {
        to: { botIds: picked.map((bot) => bot.id), people },
      });
  }, [draftKey, picked, people]);
  // Offered to named people only, with somebody else in the organization: everyone else gets
  // today's To:, Bots alone.
  const offersShared = useSharedConversationsStart();
  const shared = offersShared && startsShared(recipients, people);
  /** The person themselves, whom To: never offers. */
  const meId = useQuery(currentUserQueryOptions()).data?.id;
  /*
   * STARTED FROM A GROUP OR A CONVERSATION (`?from=`): To: begins with its people and the Bots of
   * its this person can use, once, and the person adds or takes out from there. The source stays as
   * it is and none of what was said there is copied, as ChatGPT and Microsoft Teams start a new
   * group chat from one. A Bot this person can't use stays out, and the line under To: says so.
   */
  const startedFrom = useStartedFrom(from, meId, offersShared);
  // Not over a To: the person had already changed when they left.
  const prefilled = useRef(leftTo !== undefined);
  const usable = usableBots(startedFrom?.botIds ?? [], profiles);
  const leftOut = startedFrom ? startedFrom.botIds.length - usable.length : 0;
  useEffect(() => {
    if (!startedFrom || !profiles || prefilled.current) return;
    prefilled.current = true;
    setPicked(usableBots(startedFrom.botIds, profiles));
    setPeople(startedFrom.people);
  }, [startedFrom, profiles]);
  /** The Bots the first message goes to: those in To:, else the one named with `@`, else the default. */
  const [mentioned, setMentioned] = useState<string | null>(null);
  const goesTo = selected.length
    ? selected.map((profile) => profile.id)
    : [
        profiles?.find((profile) => profile.id === mentioned)?.id ??
          fallback?.id,
      ].filter((id) => id !== undefined);
  // How the conversation will ask, picked before it exists and saved before its first message runs.
  const skipApprovals = useDraftSkipApprovals(goesTo, kept("skipApprovals"));
  const { startChosen, startGroup, startShared, startPicked, pending } =
    useStartChannel(draftKey, skipApprovals.choice);
  /*
   * A model can be picked before the first message when the conversation is with one Bot that runs
   * on OpenBot's own model. The pick is saved with the conversation, before the message runs.
   */
  const single = !group && selected.length === 1 ? selected[0] : undefined;
  /*
   * Nobody in To: is home's composer, and so is its model picker: it starts on the catalogue's
   * default, and the pick is saved with the default Bot's conversation, or says that Bot
   * picks its own model (`usePickedBotModel`, home's own).
   */
  const openBotPicks = recipients.length === 0;
  /** The Bot named with `@` while nobody is in To:: its default is what the first message runs on. */
  const mentionedBot =
    openBotPicks && mentioned
      ? profiles?.find((profile) => profile.id === mentioned)
      : undefined;
  /*
   * The one rule every box shares (`useBoxModelControl`), on the chosen Bot's list: only the models
   * it allows, where Bot Admin narrows it. Nobody in To: takes the pick until the Bot is known.
   */
  const modelControl = useBoxModelControl(
    openBotPicks ? (mentionedBot ?? null) : single,
    { botId: openBotPicks ? mentionedBot?.id : single?.id },
  );
  const models = modelControl.models;
  // A Bot that takes the pick is sent it, one that hands work out included.
  const pickable = !openBotPicks && modelControl.taking === "pick";
  const draftModel = useDraftModel(
    pickable ? models.data : undefined,
    pickable ? selected[0]?.defaultModel : undefined,
    kept("chosenBotModel"),
  );
  const pickedBotModel = usePickedBotModel(
    openBotPicks ? models.data : undefined,
    profiles,
    mentionedBot,
    kept("model"),
  );
  // A group's first message goes to all of its Bots, so no one Bot's commands are offered.
  const skillCommands = useSkillCommands(
    group ? "" : (recipients[0]?.id ?? ""),
  );
  /*
   * Nobody in To: is home's composer: `/` offers every skill any Bot has, and sending picks a Bot
   * that has the one used.
   */
  const { commands: anyBotCommands, botsFor } = useAnyBotSkillCommands(
    recipients.length === 0
      ? (profiles?.map((profile) => profile.id) ?? [])
      : [],
  );
  const attachmentLimits = useAttachmentLimits();

  /**
   * The Bots in To: now. The first stays in the URL so a reload keeps the conversation's recipient;
   * the rest of a group lives in the page. Not a separate navigation history entry.
   */
  const chooseBots = (kept: AgentProfile[]) => {
    setPicked(kept);
    setAskedForBot(false);
    void navigate({
      replace: true,
      search: {
        ...(kept[0] ? { agent: kept[0].id } : {}),
        ...(from ? { from } : {}),
      },
      state: ownedBy(composition),
    });
  };
  /**
   * People and no Bot in To:: the shared conversation starts with the Bots the message names with
   * `@`, all of them, since its first message goes to each one named. A Bot in a shared conversation
   * answers only when named, as in Slack and Teams, so naming none starts nothing: the words stay in
   * the box and the page says how to ask a Bot.
   */
  const submitSharedToNamed = async (draft: ComposerDraft) => {
    if (draft.attachments.length > 0) {
      setError({ message: GROUP_TAKES_NO_FILES });
      throw new Error(GROUP_TAKES_NO_FILES);
    }
    if (!draft.text.trim()) return;
    const botIds = draft.agentIds?.length
      ? draft.agentIds
      : draft.agentId
        ? [draft.agentId]
        : [];
    if (botIds.length === 0) {
      setError({ message: SHARED_NEEDS_A_BOT });
      throw new Error(SHARED_NEEDS_A_BOT);
    }
    setError(null);
    unsent.clear();
    setSent(seedMessage(draft.text, newId()));
    try {
      await startShared(
        botIds,
        people.map((person) => person.email),
        draft.text,
        botIds,
        from,
      );
    } catch (caught) {
      setSent(null);
      sayUnsent(caught, "Couldn't start the shared conversation. Try again.");
      throw caught;
    }
  };

  /** Nobody in To:: the default Bot, or the one named with `@`, exactly as home does. */
  const submitToPicked = async (draft: ComposerDraft) => {
    if (!draft.text.trim() && draft.attachments.length === 0) return;
    setError(null);
    unsent.clear();
    setSent(seedMessage(draft.text, newId()));
    const { pickFor } = pickedBotModel;
    try {
      if (draft.agentId) {
        const { pick, notUsed } = await pickFor(draft.agentId);
        await startChosen(
          draft.agentId,
          draft.text,
          pick,
          undefined,
          draft.attachments,
        );
        notUsed?.();
      } else
        await startPicked({
          text: draft.text,
          skills: draft.commandIds,
          roster: profiles,
          botsFor,
          files: draft.attachments,
          pickFor,
        });
    } catch (caught) {
      // The words stay in the box, with the notice over it.
      setSent(null);
      sayUnsent(caught, "Couldn't start the conversation. Try again.");
      throw caught;
    }
  };

  /** `offBox`: a suggestion's words, never in the box (`sentOffBox`). */
  const submit = async (draft: ComposerDraft, offBox = false) => {
    sentOffBox.current = offBox ? draft : null;
    const recipient = recipients[0];
    if (!recipient) {
      if (shared) await submitSharedToNamed(draft);
      else if (fallback) await submitToPicked(draft);
      return;
    }
    if (!canSend(recipients, draft.text, draft.attachments.length)) return;
    if (shared) {
      // A shared conversation's messages carry words only, as a group's do.
      if (draft.attachments.length > 0) {
        setError({ message: GROUP_TAKES_NO_FILES });
        throw new Error(GROUP_TAKES_NO_FILES);
      }
      setError(null);
      unsent.clear();
      setSent(seedMessage(draft.text, newId()));
      try {
        // To: is who the first message is to: the Bots in it answer, or only the ones it names.
        await startShared(
          recipients.map((entry) => entry.id),
          people.map((person) => person.email),
          draft.text,
          draft.agentIds?.length
            ? draft.agentIds
            : recipients.map((entry) => entry.id),
          from,
        );
      } catch (caught) {
        setSent(null);
        sayUnsent(caught, "Couldn't start the shared conversation. Try again.");
        throw caught;
      }
      return;
    }
    if (group) {
      // A group's messages carry words only, in this first message as in every later one. Files
      // held before a second Bot was added are refused out loud and stay on the strip.
      if (draft.attachments.length > 0) {
        setError({ message: GROUP_TAKES_NO_FILES });
        throw new Error(GROUP_TAKES_NO_FILES);
      }
      setError(null);
      unsent.clear();
      // The message, and "Thinking" under it, while the group is made and the message sent to it.
      setSent(seedMessage(draft.text, newId()));
      try {
        // An `@` addresses one Bot, as it does in every later message of the group.
        await startGroup(
          recipients.map((entry) => entry.id),
          draft.text,
          draft.agentId,
        );
      } catch (caught) {
        setSent(null);
        sayUnsent(caught, "Couldn't start the group. Try again.");
        throw caught;
      }
      return;
    }

    setError(null);
    unsent.clear();
    setSent(seedMessage(draft.text, newId()));

    try {
      const model = await draftModel.atSend({ botId: recipient.id });
      const [bot] = selected;
      // Recorded, then started: a coworker picked here is as much a choice as an `@` on the
      // home screen, and the trail has to say so for both.
      // A `/` skill stays at the start of the words, where the server finds it, as it does for
      // every later message.
      await startChosen(
        recipient.id,
        draft.text,
        model && bot && !(await takesNoModelChoice(queryClient, bot))
          ? model.request
          : null,
        undefined,
        draft.attachments,
      );
    } catch (caught) {
      // Preserve the unsent draft when channel creation fails, with the notice over it.
      setSent(null);
      sayUnsent(caught, "Couldn't start the conversation. Try again.");
      throw caught;
    }
  };

  // Only the first wait is blank. A retry keeps the notice, its focus and the disabled box.
  if (profiles === undefined && !rosterAnswered) return null;

  return (
    <div className="flex h-full flex-col">
      <div
        className="sticky top-0 flex flex-row min-h-12 items-center px-3 py-2 md:min-h-14 md:px-5"
        data-slot="conversation-header"
      >
        <SidebarToggle className="mr-1" />
        <span className="text-sm text-muted-foreground">To:</span>
        <ToField
          bots={selected}
          fallbackName={fallback?.name}
          inputRef={pickerInput}
          meId={meId}
          onChange={(next) => {
            chooseBots(next.bots);
            setPeople(next.people);
          }}
          onNewBot={() => setCreatingBot(true)}
          onOpenChange={setPickerOpen}
          open={pickerOpen}
          people={offersShared ? people : []}
          peopleOffered={offersShared}
          roster={offered ?? []}
        />
      </div>
      {startedFrom ? (
        <p
          className="border-b border-border px-4 py-2 text-muted-foreground text-xs"
          data-slot="started-from"
        >
          {startedFromLine({
            name: startedFrom.name,
            group: startedFrom.group,
            leftOut,
          })}
        </p>
      ) : null}
      {shared ? (
        <p className="border-b border-border px-4 py-2 text-muted-foreground text-xs">
          {SHARED_NOTE}
        </p>
      ) : null}
      <NewBotSheet
        open={creatingBot}
        onClose={() => setCreatingBot(false)}
        onCreated={(agentId) => {
          setCreatingBot(false);
          void queryClient
            .fetchQuery(agentQueryOptions(agentId))
            .then((profile) => {
              setPicked((current) => {
                const existing = current ?? selected;
                return existing.some((bot) => bot.id === profile.id)
                  ? existing
                  : [...existing, profile];
              });
              if (selected.length === 0)
                void navigate({
                  replace: true,
                  search: { agent: agentId },
                  state: ownedBy(composition),
                });
            })
            .catch(() => {
              setError({
                message:
                  "Your Bot was created, but could not be selected. Choose it from the recipient list.",
              });
            });
        }}
      />
      <ConversationView
        /*
         * `@` offers the Bots in To:. The conversation does not exist until the first message is
         * sent, so the people it is with are the ones picked here, and a first message can address
         * one of them as every later one can.
         */
        agents={toAgentOptions(selected.length ? selected : offered)}
        // The message is what the page is for, so the caret starts in it, with or without a Bot
        // in To:. A Bot the URL names is waited for first (the caret comes once it is read).
        autoFocus
        // Commands must be loaded before the first channel message is sent.
        commands={recipients.length ? skillCommands : anyBotCommands}
        /*
         * Files are held until the first message creates the conversation, then sent with it. Not
         * for a group: its messages carry words only, so its composer offers no `+`.
         */
        holdsFilesUntilSent={!group}
        // A shared conversation's first message may name several of its Bots, as every later one can.
        severalAgents={shared}
        // This new conversation's unsent message, kept with it as its Bots are (`composition`).
        draftKey={draftKey}
        attachmentLimits={attachmentLimits}
        onAddressedChange={setMentioned}
        /*
         * None in a shared start: a shared conversation's Bots answer on their own models, and the
         * start takes no model to give them, so a choice here would be quietly dropped.
         */
        modelPicker={
          shared ? undefined : (
            <>
              {openBotPicks ? (
                <ModelPicker
                  // None for a Bot on a model of its own; Auto alone where one model is all there is.
                  autoOnly={modelControl.autoOnly}
                  catalogue={modelControl.catalogue}
                  defaultModel={pickedBotModel.defaultModel}
                  defaultPick={pickedBotModel.defaultPick}
                  disabled={!fallback}
                  onChange={pickedBotModel.choose}
                  value={pickedBotModel.value}
                />
              ) : (
                <ModelPicker
                  autoOnly={modelControl.autoOnly}
                  catalogue={modelControl.catalogue}
                  defaultModel={draftModel.defaultModel}
                  defaultPick={draftModel.defaultPick}
                  onChange={draftModel.choose}
                  value={draftModel.value}
                />
              )}
              {skipApprovals.picker}
            </>
          )
        }
        /*
         * Only a Bot that can't be loaded shuts the box. While a Bot the URL names is still being
         * read, the box takes words as it does while a Bot works, and sending waits for it
         * (`pending` below): a box switched off for that moment lost whatever was typed in it.
         */
        disabled={Boolean(loadError)}
        /*
         * NO BOT AT ALL: SENDING WAITS FOR ONE. The composer used to be disabled until To: had
         * somebody in it, and a disabled composer is a dead end: it took a paste but no typing, no
         * caret, and an Enter that went nowhere with nothing said. It takes words as home's does.
         * With a Bot for OpenBot to pick, Enter sends; with none, Enter opens To: (where New Bot is)
         * and says why. The words stay put, and the caret comes back to them once a Bot is picked.
         */
        {...(recipients.length === 0 && !fallback
          ? {
              onSendHeld: () => {
                setAskedForBot(true);
                setPickerOpen(true);
                pickerInput.current?.focus();
              },
            }
          : {})}
        messages={sent ? [sent] : []}
        /*
         * Sent, and the Bot has the turn from here: the "Thinking" line under the message, as the
         * conversation draws it. Making the conversation can take seconds (OpenBot picking the Bot
         * is a model call), and the message alone under a box that had emptied read as broken. A
         * group's first message too: its transcript says "Thinking" under it once it opens.
         */
        busy={sent !== null}
        starterSuggestions={
          !group && !sent ? (
            <StarterSuggestions
              bot={selected[0]}
              disabled={pending || Boolean(loadError) || waitingForUrlAgent}
              onSelect={(text) =>
                submit(
                  {
                    text,
                    commandIds: [],
                    attachments: [],
                    agentId: recipients[0]?.id ?? null,
                    isEmpty: false,
                  },
                  true,
                )
              }
            />
          ) : undefined
        }
        // Try again on a first message that wasn't sent presses this box's Send (`useUnsentNotice`).
        sendAgainKey={draftKey}
        notice={
          loadError || error ? (
            <div className="flex items-center gap-3 px-3.5 pb-2">
              <p className="text-sm text-destructive" role="alert">
                {loadError ?? failureSaid(error)}
              </p>
              {profiles === undefined && !isHeld(rosterFailure) && (
                <Button
                  aria-busy={readingRoster}
                  className="shrink-0 phone:min-h-11"
                  disabled={readingRoster}
                  focusableWhenDisabled
                  onClick={() => void retryRoster()}
                  size="sm"
                  variant="outline"
                >
                  {readingRoster ? "Trying again…" : "Try again"}
                </Button>
              )}
            </div>
          ) : unsent.notice ? (
            unsent.notice
          ) : askedForBot && recipients.length === 0 ? (
            <p
              className="px-3.5 pb-2 text-sm text-muted-foreground"
              role="status"
            >
              Choose a Bot first.
            </p>
          ) : null
        }
        onSubmit={async (draft) => {
          // Until its conversation is made, a page that dies leaves these words to the next one.
          rememberSendingDraft(SENDING_FROM, draftKey);
          try {
            await submit(draft);
          } finally {
            forgetSendingDraft(SENDING_FROM);
          }
        }}
        pending={pending || waitingForUrlAgent}
      />
    </div>
  );
}
