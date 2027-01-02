import {
  isBotSettingsPage,
  skillFileOf,
} from "@openbot/shared/bot-settings-addresses";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import { motion, useReducedMotion } from "motion/react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { z } from "zod";
import { AgentProfile } from "@/components/agents/agent-profile";
import { ConversationApprovals } from "@/components/approvals/inline-approval";
import {
  ARTIFACT_PANEL_WIDTH,
  ArtifactPanelViewer,
  artifactPanelSearch,
} from "@/components/artifacts/artifact-panel";
import { ArtifactPanelTitle } from "@/components/artifacts/viewer/panel-title";
import { ConversationPrivacy } from "@/components/bot-admin/sharing/conversation-privacy";
import { BotPausedBanner } from "@/components/bot-profile/pause-banner";
import { botSettingsAddress } from "@/components/bot-settings/address";
import {
  BOT_SETTINGS_PANEL,
  openBotSettings,
} from "@/components/bot-settings/open-bot-settings";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  CanvasButton,
  CanvasContext,
  CanvasTitle,
} from "@/components/channels/canvas";
import { CanvasPanel } from "@/components/channels/canvas-panel";
import { useCanvasSidePanel } from "@/components/channels/canvas-side-panel";
import { ChannelChat } from "@/components/channels/channel-chat";
import {
  conversationDraftKey,
  putWordsInBox,
} from "@/components/channels/composer/saved-draft";
import { ConversationActions } from "@/components/channels/conversation-actions";
import {
  FILES_AND_LINKS,
  FilesAndLinksButton,
  FilesAndLinksPanel,
} from "@/components/channels/conversation-files";
import {
  ConversationGone,
  ConversationHeld,
  type ConversationNotHere,
  heldLooking,
  useConversationElsewhere,
} from "@/components/channels/conversation-gone";
import { useFilesSidePanel } from "@/components/channels/files-side-panel";
import {
  HeaderCallButton,
  HeaderCallPanel,
} from "@/components/channels/header-call";
import {
  useNewCallSlot,
  useStartCallWhenAsked,
  VoiceCallSlot,
} from "@/components/channels/voice-call-slot";
import {
  ChiefOfStaffActions,
  ChiefOfStaffFoldedRows,
  ChiefOfStaffIntro,
  ChiefOfStaffLinks,
  ChiefOfStaffOverConversation,
  useIsChiefOfStaffConversation,
} from "@/components/chief-of-staff/in-conversation";
import { ComputerChatControls } from "@/components/computer/computer-controls";
import { ComputerViewPanel } from "@/components/computer/computer-panel";
import {
  ComputerPanelButton,
  useComputerPanelOpener,
} from "@/components/computer/redesign-computer";
import { useCardsFirst } from "@/components/computer/use-cards-first";
import {
  IconListDetails,
  IconSettings,
  IconUserPlus,
} from "@/components/icons";
import { ImportedFromBadge } from "@/components/imports/imported-from";
import {
  DetailPanel,
  detailFitsBeside,
} from "@/components/layout/detail-panel";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import {
  ConversationOptions,
  optionsBotOf,
} from "@/components/main-chat/conversation-options";
import { HeadFold, useHeadFold } from "@/components/main-chat/head-fold";
import { MainChatHeading } from "@/components/main-chat/main-chat-heading";
import { chatPlaceOf } from "@/components/main-chat/use-main-chat-view";
import { HeadSearchButton } from "@/components/navigation/head-search-button";
import { PlanHeadingButtons } from "@/components/planning/plan-heading";
import {
  useWorkPanelsDrawn,
  WorkLane,
  WorkPanelsToggle,
} from "@/components/planning/work-panels";
import { InSkinHead, useSkinHead } from "@/components/redesign-shell/head-slot";
import {
  SMALL_SCREEN,
  useMedia,
} from "@/components/redesign-shell/shell-state";
import {
  useInNewFrame,
  useSidePanelIfAny,
} from "@/components/redesign-shell/side-panel/side-panel";
import { StartGroupDialog } from "@/components/shared-conversation/start-group-dialog";
import { TaskDetails } from "@/components/tasks/task-details";
import { Button } from "@/components/ui/button";
import { agentListQueryOptions, agentQueryOptions } from "@/lib/agents/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { botItSitsUnder, opensAsGroup } from "@/lib/channels/kind";
import { conversationLoadFailure } from "@/lib/channels/load-failure";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import {
  type AgentChannel,
  channelQueryOptions,
  listedChannel,
} from "@/lib/channels/queries";
import { type ChatPlace, showInChat } from "@/lib/channels/show-in-chat";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { ClientError } from "@/lib/client";
import { useOpenComputerOnRequest } from "@/lib/computers/panel-view";
import {
  forgetKeptConversation,
  useKeptTranscriptReady,
  warmKeptConversation,
} from "@/lib/copilot/kept-transcripts";
import {
  useMainChats,
  useNoBotComputers,
  useSharedConversationsStart,
} from "@/lib/deployment/queries";
import { useConnectionLost } from "@/lib/desktop/connection-lost";
import { useOpensFromHere } from "@/lib/history-trail";
import { loadFailure } from "@/lib/load-failure";
import { EASE_OUT } from "@/lib/motion";
import { useOrganizationChoices } from "@/lib/organizations/queries";
import {
  TranscriptScrollerReport,
  useConversationReading,
} from "@/lib/phone/conversation-reading";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { loadFirstScreen } from "@/lib/route-data";
import { searchWith } from "@/lib/sidebar-layout/panel-address";
import { useConversationJobs } from "@/lib/tasks/conversation-jobs";
import { subthreadJob } from "@/lib/tasks/queries";

const chatSearchSchema = z.object({
  settings: z.boolean().optional(),
  /** Opens the Bot's screen in the shared detail pane. */
  watch: z.boolean().optional(),
  /** Opens a task's details (who ran it, what it read and made) in the shared detail pane. */
  details: z.boolean().optional(),
  /** Opens the canvas: the Bot's newest answer drawn beside the conversation (canvas.tsx). */
  canvas: z.boolean().optional(),
  /** Opens the conversation's Files and links beside it (conversation-files.tsx). */
  files: z.boolean().optional(),
  /**
   * Words to put in the conversation's box, unsent, as Home's `?ask=` puts them in Home's: a link's
   * message for a Bot ("Chief of Staff, plan my week with me…"), sent only when the person sends it.
   * Taken off the address once in the box, so going back or reloading doesn't put them there again.
   */
  ask: z.string().max(2000).optional(),
  /**
   * Opens Start a group over the chat, in the new design: a separate conversation with this Bot and
   * the people and Bots picked (start-group-dialog.tsx). Set by Add people and the chat's options menu.
   */
  startGroup: z.boolean().optional(),
  /**
   * In the new design, a page of Bot settings to open beside the chat, as addresses before the side
   * panel kept its own said it. Said again as the panel's address (`panel=bot-settings`), which keeps
   * it through a reload. Anything else is ignored.
   */
  botSettings: z
    .string()
    .optional()
    .transform((value) => (isBotSettingsPage(value) ? value : undefined))
    .catch(undefined),
  /**
   * With `botSettings=instructionsFile`, a skill's file to open on it, by its path in Bot admin's
   * tree (`botFilePath`). Said again with it.
   */
  botFile: z
    .string()
    .optional()
    .transform((value) => (value && skillFileOf(value) ? value : undefined))
    .catch(undefined),
  /** The one thing that page shows, where the address named one (a run's trace). */
  botSettingsItem: z.string().min(1).optional().catch(undefined),
  /**
   * Start the conversation's call once it is open: a new subthread's Call, pressed before the first
   * send, makes the subthread and opens it with this, as ChatGPT and Claude start voice from a new
   * chat. Taken off the address at once, so a reload or Back doesn't call again.
   */
  call: z.boolean().optional().catch(undefined),
  ...artifactPanelSearch,
});

const HEADING_ENTRANCE_SECONDS = 0.18;
const HEADING_ENTRANCE_OFFSET = "translateY(4px)";

/**
 * Shared detail pane width for the live screen view. A glimpse, not a place to read the page: it shows that the Bot is
 * browsing and roughly what, and the full-size view (one click on the picture) is where the page is read.
 */
const SCREEN_PANEL_WIDTH = 360;

export const Route = createFileRoute("/_authed/_app/channel/$channelId")({
  staticData: { arrival: "conversation" },
  validateSearch: chatSearchSchema,
  // Only the conversation itself, never its history, so a sidebar hover can't pull a thread's history. A gone
  // conversation's error reaches the page's own notice, not the router's error screen.
  loader: ({ context, params }) => {
    // Its copy on this device, when it is a recent one, read while the server is asked for it.
    warmKeptConversation(params.channelId);
    return loadFirstScreen(context.queryClient, [
      channelQueryOptions(params.channelId),
    ]);
  },
  component: RouteComponent,
});

function RouteComponent() {
  const { channelId } = Route.useParams();
  const {
    settings,
    watch,
    details,
    canvas,
    files,
    artifact,
    artifactVersion,
    ask,
    botSettings,
    botFile,
    botSettingsItem,
    startGroup,
    call,
  } = Route.useSearch();
  /*
   * A link's words go in the box before the box reads what it keeps (`putWordsInBox`): this renders
   * before the conversation's box mounts, and the box reads its kept words once, as it mounts.
   */
  useState(() =>
    ask ? putWordsInBox(conversationDraftKey(channelId), ask) : false,
  );
  const channel = useQuery(channelQueryOptions(channelId));
  /*
   * While the conversation's own read is on its way, it is named from the sidebar's list when the
   * list has it: for as long as OpenBot can't be reached that read waits, and the header stayed bare.
   */
  const listed = listedChannel(useQueryClient(), channelId);
  const named = channel.data ?? listed;
  // In the redesign, a Bot's main chat and its subthreads are headed by the Bot (`MainChatHeading`).
  const mainChats = useMainChats();
  const agentList = useQuery(agentListQueryOptions());
  const leadProfile = agentList.data?.find(
    (bot) =>
      channel.data !== undefined && bot.id === botItSitsUnder(channel.data),
  );
  /*
   * Named by the one rule every screen names a Bot by (`Listed.shown`): in the new design the
   * coordinator's Bot heads its conversations as the checks across Bots, and Back goes to the Inbox.
   * Nothing is drawn until that rule is known, so "Chief of Staff" is never drawn and then replaced.
   */
  const listedBot = useListedBot();
  const leadBot =
    leadProfile && listedBot.ready
      ? listedBot.shown({
          id: leadProfile.id,
          name: leadProfile.name,
          seed: leadProfile.avatarSeed,
          finish: leadProfile.finish ?? null,
        })
      : undefined;
  const mainHeading =
    mainChats && channel.data && chatPlaceOf(channel.data) && leadBot ? (
      <MainChatHeading bot={leadBot} channel={channel.data} />
    ) : null;
  // Add people, for a person the server lets start a shared conversation: offered them, with
  // somebody else in the organization to add.
  const sharedOffered = useSharedConversationsStart();
  /*
   * The new design's head carries Call and the live call (voice-call-slot.ts), and ends in the
   * conversation's options. On a phone, Files, Canvas and Computer move from the head into them.
   */
  const redesign = useRedesignDrawn();
  // The conversation's options read the frame's side panel and shell: drawn only inside the frame.
  const inNewFrame = useInNewFrame();
  const callSlot = useNewCallSlot();
  const phone = useMedia(SMALL_SCREEN);
  /*
   * Whom the conversation's options speak for: every conversation drawn here has them (a main chat,
   * a subthread, an older or an imported one, one whose Bot the person no longer has), never only
   * the ones a Bot's heading heads (`optionsBotOf`).
   */
  const optionsBot = channel.data
    ? optionsBotOf(
        channel.data,
        leadBot,
        agentList.isSuccess && listedBot.ready,
      )
    : undefined;
  // Where the head ends in its options, what it can't fit folds into them (head-fold.tsx).
  const optionsShown =
    inNewFrame && optionsBot !== undefined && channel.data !== undefined;
  const toolsInOptions = optionsShown && phone;
  /*
   * A Bot's work panels: beside its main chat in the new design, never on a phone (the head's Tasks,
   * Routines and Goals are the way there), and not in a subthread (components/planning/work-panels).
   */
  const workPanels =
    redesign && !phone && mainHeading !== null && channel.data?.main === true;
  const workPanelsDrawn = useWorkPanelsDrawn() && workPanels;
  // Bot Admin: the private marker beside the name.
  const botAdmin = useBotAdmin();
  // The connection line says why nothing loads; the pane says only that the conversation will show.
  const { lost } = useConnectionLost();
  // Named in a failure only for somebody with another organization the conversation could be in.
  const organizations = useOrganizationChoices();
  const organization =
    organizations && organizations.organizations.length > 1
      ? organizations.organizations.find(
          (one) => one.id === organizations.currentId,
        )?.name
      : undefined;
  /*
   * Not where the person works: looked for in their other organizations, and opened in the one that
   * has it (a notification or a link from before addresses named their organization), or said plainly
   * to be gone.
   */
  const notHere = useConversationElsewhere(channelId, channel.error);
  /*
   * Deleted, or no longer the person's to open: what was kept of it, in memory and on this device,
   * goes (lib/copilot/kept-transcripts.ts). It was never drawn: the chat waits on this read.
   */
  const lostAccess =
    channel.error instanceof ClientError &&
    (channel.error.status === 404 || channel.error.status === 403);
  useEffect(() => {
    if (lostAccess) forgetKeptConversation(channelId);
  }, [lostAccess, channelId]);
  // The Chief of Staff's own conversation is its page: it adds what it has to this one.
  const chief = useIsChiefOfStaffConversation(channelId);
  const fold = useHeadFold(optionsShown);
  /*
   * Under a skin's bar that names this conversation (`SkinVariant.names`), the head's tools are in
   * the bar (head-slot.tsx), and a head left with nothing to show is kept for screen readers only:
   * one bar, never the skin's with a row of this head's buttons under it.
   */
  const skinHead = useSkinHead();
  const namedByBar =
    skinHead.element !== null &&
    !skinHead.few &&
    (skinHead.names === "page" ||
      (skinHead.names === "bot" &&
        mainHeading !== null &&
        channel.data?.main === true));
  const headHasMore =
    !!channel.data?.importedFrom ||
    chief ||
    (botAdmin && !!channel.data?.audience?.private);
  const headInBar = namedByBar && !headHasMore;
  const navigate = Route.useNavigate();
  useEffect(() => {
    if (ask === undefined) return;
    void navigate({
      replace: true,
      search: (previous) => ({ ...previous, ask: undefined }),
    });
  }, [ask, navigate]);
  // A call asked for by the address starts once the chat has published it to the head.
  useStartCallWhenAsked(callSlot, call === true);
  useEffect(() => {
    if (call === undefined) return;
    void navigate({
      replace: true,
      search: (previous) => ({ ...previous, call: undefined }),
    });
  }, [call, navigate]);
  // The new design's side panel, where a page of Bot settings an address names opens.
  const sidePanel = useSidePanelIfAny();
  const opensFromHere = useOpensFromHere();
  const classicSettingsOpen = !sidePanel && settings === true;
  const prefersReducedMotion = useReducedMotion();
  // The heading eases in only when its name arrives after the conversation opened (a cold load).
  // Moving between conversations whose names are already known, often from the keyboard, shows the
  // new name at once: an entrance on every switch reads as the app catching up.
  const [arrival, setArrival] = useState({
    channelId,
    nameKnown: Boolean(named?.name),
  });
  if (arrival.channelId !== channelId) {
    setArrival({ channelId, nameKnown: Boolean(named?.name) });
  }
  const nameKnownOnArrival =
    arrival.channelId === channelId ? arrival.nameKnown : Boolean(named?.name);
  const headingEnters = !nameKnownOnArrival;
  const isWatching = watch === true;
  // A task's own conversation: its details open beside it, as its own read holds it (`useConversationJobs`).
  const ownJobs = useConversationJobs({ channelId }, true);
  const task = ownJobs?.length
    ? (subthreadJob(ownJobs).latest ?? undefined)
    : undefined;
  const isShowingDetails = details === true && task !== undefined;
  /** Channel routing currently supports one coworker. */
  const agentId = channel.data?.agentIds[0];
  /*
   * Older links to the conversation's Bot (?settings=true) or a page of its settings are now kept
   * as the side panel's own address (lib/sidebar-layout/panel-address.ts), which opens it, and keeps
   * it through a reload.
   */
  useEffect(() => {
    if (!sidePanel || !agentId || (!botSettings && !settings)) return;
    const address = botSettingsAddress(agentId, {
      page: botSettings ?? "profile",
      file: botFile,
      item: botSettingsItem,
    });
    void navigate({
      replace: true,
      search: (previous) =>
        searchWith(
          {
            ...previous,
            settings: undefined,
            botSettings: undefined,
            botFile: undefined,
            botSettingsItem: undefined,
          },
          address,
        ) as typeof previous,
    });
  }, [
    sidePanel,
    settings,
    botSettings,
    botFile,
    botSettingsItem,
    agentId,
    navigate,
  ]);
  const botSettingsOpen =
    sidePanel?.current?.name === BOT_SETTINGS_PANEL &&
    sidePanel.current.bot === agentId &&
    sidePanel.current.view === null;
  const toggleSettings = () => {
    if (!sidePanel) return show(classicSettingsOpen ? null : "settings");
    if (botSettingsOpen) return sidePanel.close();
    if (agentId)
      openBotSettings(sidePanel, { botId: agentId, chatId: channelId });
  };
  const noComputers = useNoBotComputers() === true;
  // Read with the conversation, as the deployment is: the Computer waits for the Bot to say which
  // computer it works on (Bot.computer), and on a phone a sheet whose content arrives after it opened
  // is drawn below the screen in WebKit.
  useQuery({
    ...agentQueryOptions(agentId ?? ""),
    enabled: agentId !== undefined,
  });

  useMarkOpenChannelRead(channelId);

  // Whether the Computer has room beside the conversation, or would be a sheet over it.
  const [computerFits, setComputerFits] = useState(false);
  // Over the conversation, a card waiting on the person closes the Computer and keeps it shut.
  useCardsFirst({
    botId: agentId,
    threadId: channel.data?.threadId,
    covers: !computerFits,
    watching: isWatching,
    close: () => show(null),
    computers: !noComputers,
  });

  /*
   * A Bot using its browser no longer opens the screen: the Computer button marks it
   * (`ComputerChatControls`), and the person opens it to watch.
   */

  /*
   * In the new design the conversation head's Computer and Canvas open in place in the side panel (`#openComputer`,
   * `#openCanvas`), and a second press closes them; null in today's frame, where they open this screen's own pane.
   */
  const openComputerPanel = useComputerPanelOpener();
  // A command in the chat clicked opens the Computer on its terminal.
  useOpenComputerOnRequest(agentId, () =>
    openComputerPanel && agentId
      ? openComputerPanel({
          botId: agentId,
          name: channel?.data?.name,
          chat: channelId,
        })
      : show("watch"),
  );

  // On a phone, under the new design, the header steps aside while the person reads down.
  const reading = useConversationReading();
  // The head is both the reading header's and the fold's to measure.
  const readingHeadRef = reading.on ? reading.headerProps.ref : undefined;
  const foldRef = fold.ref;
  const headRef = useCallback(
    (element: HTMLElement | null) => {
      foldRef(element);
      readingHeadRef?.(element);
    },
    [foldRef, readingHeadRef],
  );

  // An artifact opened from a card in the conversation, in the same pane.
  const isShowingArtifact = artifact !== undefined;
  // The Bot's drawn analysis, beside the conversation; an artifact opened over it wins the pane.
  const threadId = channel.data?.threadId;
  const canvasPanel = useCanvasSidePanel(threadId, channelId, agentId ?? null);
  // In the new design Files and links opens in the side panel too (`#chatFiles`), a file as a page of it.
  const filesPanel = useFilesSidePanel(channelId, agentId ?? null, threadId);
  const isShowingCanvas =
    canvas === true && !isShowingArtifact && threadId !== undefined;
  // The conversation's Files and links, beside it; an artifact or the canvas wins the pane.
  const isShowingFiles =
    files === true && !isShowingArtifact && !isShowingCanvas;
  // Whether Files and links has room beside the conversation, or is a sheet over it.
  const [filesFit, setFilesFit] = useState(true);

  // Settings, watch, a task's details, the canvas, the files and an artifact share one pane; opening one clears the others' URL flags.
  const show = (
    next: "settings" | "watch" | "details" | "canvas" | "files" | null,
  ) => {
    return navigate({
      search: (previous) => ({
        ...previous,
        settings: next === "settings" ? true : undefined,
        watch: next === "watch" ? true : undefined,
        details: next === "details" ? true : undefined,
        canvas: next === "canvas" ? true : undefined,
        files: next === "files" ? true : undefined,
        artifact: undefined,
        artifactVersion: undefined,
      }),
    });
  };
  // What a press in Files and links opens: an artifact in this pane, as its card in the chat opens it.
  const filesActions = {
    openArtifact: (id: string) =>
      void navigate({
        search: (previous) => ({
          ...previous,
          settings: undefined,
          watch: undefined,
          details: undefined,
          canvas: undefined,
          files: undefined,
          artifact: id,
          artifactVersion: undefined,
        }),
      }),
    // A sheet over the conversation closes first, so the person sees where it went.
    showInChat: (place: ChatPlace) => {
      if (isShowingFiles && !filesFit) void show(null);
      showInChat(channelId, place);
    },
  };
  // One object while the router is the same, so the cards that open the canvas don't draw again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `show` reads the newest search when called.
  const canvasControls = useMemo(
    () => ({
      open: () =>
        canvasPanel ? canvasPanel.setOpen(true) : void show("canvas"),
    }),
    [navigate, canvasPanel?.setOpen],
  );

  // In the new design a conversation that is gone is the frame's unavailable state, in place of the
  // whole page: no header over it naming a conversation that isn't there.
  if (redesign && notHere === "gone") return <ConversationGone />;

  const body = (
    <ChannelBody
      channel={channel.data}
      intro={chief ? <ChiefOfStaffIntro /> : undefined}
      isPending={channel.isPending}
      notHere={notHere}
      waitingForOpenBot={lost}
      failure={
        channel.error
          ? loadFailure(
              channel.error,
              conversationLoadFailure(channel.error, organization),
            )
          : null
      }
    />
  );

  return (
    <CanvasContext.Provider value={canvasControls}>
      <VoiceCallSlot.Provider value={redesign ? callSlot : null}>
        {/*
         * A page opened by a press in here (a card, a reply's menu, a notice, the Bot's panel) goes
         * back to this conversation (lib/history-trail.ts). `contents`: no box, so no layout.
         */}
        <div className="contents" onClickCapture={opensFromHere}>
          <DetailPanel
            onClose={() => show(null)}
            open={
              isShowingArtifact ||
              isShowingCanvas ||
              isShowingFiles ||
              ((classicSettingsOpen || isWatching || isShowingDetails) &&
                agentId !== undefined)
            }
            detailWidth={
              isShowingArtifact || isShowingCanvas
                ? ARTIFACT_PANEL_WIDTH
                : isWatching
                  ? SCREEN_PANEL_WIDTH
                  : undefined
            }
            onRoomChange={(room) => {
              setComputerFits(detailFitsBeside(room, SCREEN_PANEL_WIDTH));
              setFilesFit(detailFitsBeside(room));
            }}
            title={
              isShowingArtifact ? (
                <ArtifactPanelTitle artifactId={artifact} />
              ) : isShowingCanvas ? (
                <CanvasTitle threadId={threadId} />
              ) : isShowingFiles ? (
                <span className="truncate px-2 font-medium text-sm">
                  {FILES_AND_LINKS}
                </span>
              ) : isWatching ? (
                "Computer"
              ) : isShowingDetails ? (
                "Task details"
              ) : undefined
            }
            waiting={
              channel.data ? (
                <ConversationApprovals threadId={channel.data.threadId} />
              ) : null
            }
            detail={
              isShowingArtifact ? (
                <ArtifactPanelViewer
                  artifactId={artifact}
                  onVersionChange={(next) =>
                    navigate({
                      search: (previous) => ({
                        ...previous,
                        artifactVersion: next,
                      }),
                      replace: true,
                    })
                  }
                  version={artifactVersion}
                />
              ) : isShowingCanvas ? (
                <CanvasPanel threadId={threadId} />
              ) : isShowingFiles ? (
                <FilesAndLinksPanel
                  actions={filesActions}
                  conversationId={channelId}
                />
              ) : agentId === undefined ? null : isShowingDetails && task ? (
                <TaskDetails task={task} />
              ) : isWatching ? (
                // Manual watch remains active even when there is no current browser action.
                <ComputerViewPanel
                  agentId={agentId}
                  name={channel?.data?.name}
                />
              ) : (
                <AgentProfile
                  agentId={agentId}
                  footer={
                    channel.data ? (
                      <ConversationActions
                        botIds={channel.data.agentIds}
                        channelId={channelId}
                        main={channel.data.main === true}
                        leave={() => navigate({ to: "/" })}
                      />
                    ) : null
                  }
                />
              )
            }
          >
            <TranscriptScrollerReport.Provider
              value={reading.on ? reading.report : null}
            >
              <div
                className={
                  // A Bot's main chat measures itself for its work panels (planning.css).
                  workPanels
                    ? "work-conversation flex min-h-0 flex-1 flex-col"
                    : "flex min-h-0 flex-1 flex-col"
                }
                // On a phone the header steps aside while the person reads down (`useConversationReading`).
                {...(reading.on ? reading.layerProps : {})}
              >
                <div className="flex flex-col">
                  <div
                    // A container, so what sits beside the name can give way to it when the header is narrow.
                    className="@container/conversation-header sticky top-0 flex flex-row justify-between gap-2 min-h-12 items-center px-3 py-2 md:min-h-14 md:px-5"
                    data-slot="conversation-header"
                    data-in-skin-bar={headInBar ? "" : undefined}
                    data-work-panels={workPanelsDrawn ? "shown" : undefined}
                    {...(reading.on ? reading.headerProps : {})}
                    ref={headRef}
                  >
                    {/* Keyed on the displayed name so cold channel loads animate the resolved name, not the id. */}
                    <div
                      className="flex min-w-0 flex-1 items-center gap-1.5"
                      data-head-start=""
                    >
                      <SidebarToggle />
                      {mainHeading}
                      {mainHeading ? null : (
                        <>
                          <motion.div
                            animate={{ opacity: 1 }}
                            className="shrink-0"
                            // A skin whose own bar names the page keeps this for screen readers only (skins.css).
                            data-slot="conversation-title"
                            initial={headingEnters ? { opacity: 0 } : false}
                            key={`avatar:${named?.name ?? channelId}`}
                            transition={{
                              duration: HEADING_ENTRANCE_SECONDS,
                              ease: EASE_OUT,
                            }}
                          >
                            <ChannelAvatar
                              participantIds={named?.agentIds ?? []}
                              size={24}
                            />
                          </motion.div>
                          <motion.span
                            animate={
                              prefersReducedMotion
                                ? { opacity: 1 }
                                : { opacity: 1, transform: "translateY(0px)" }
                            }
                            className="min-w-0 truncate font-medium text-sm"
                            data-head-title=""
                            data-slot="conversation-title"
                            title={named?.name}
                            initial={
                              !headingEnters
                                ? false
                                : prefersReducedMotion
                                  ? { opacity: 0 }
                                  : {
                                      opacity: 0,
                                      transform: HEADING_ENTRANCE_OFFSET,
                                    }
                            }
                            key={`name:${named?.name ?? channelId}`}
                            transition={{
                              duration: HEADING_ENTRANCE_SECONDS,
                              ease: EASE_OUT,
                            }}
                          >
                            {/* Nothing while it loads, unless the list names it; one that could not load is still a conversation. */}
                            {named?.name ??
                              (channel.error && notHere !== "looking"
                                ? "Conversation"
                                : null)}
                          </motion.span>
                        </>
                      )}
                      {/* Where it came from, for a conversation imported from another assistant. */}
                      {channel.data?.importedFrom ? (
                        <ImportedFromBadge
                          importedFrom={channel.data.importedFrom}
                        />
                      ) : null}
                      {chief ? (
                        <HeadFold name="lists">
                          <ChiefOfStaffLinks folds={optionsShown} />
                        </HeadFold>
                      ) : null}
                      {/* Bot Admin: a chat no Bot shares says it is private. */}
                      {botAdmin && channel.data?.audience?.private ? (
                        <ConversationPrivacy
                          audience={channel.data.audience}
                          botName={named?.name ?? ""}
                          conversationId={channelId}
                          starter={false}
                        />
                      ) : null}
                    </div>
                    <InSkinHead into={namedByBar}>
                      <div className="conversation-head-tools flex shrink-0 flex-row items-center gap-1.5">
                        {/*
                         * What doesn't fit folds into the options, the least needed first, in
                         * HEAD_FOLD_ORDER (head-fold.tsx); each folded control is a row there.
                         */}
                        {mainHeading && leadBot ? (
                          <HeadFold name="work">
                            <PlanHeadingButtons
                              bot={{ id: leadBot.id, name: leadBot.name }}
                              chat={channelId}
                            />
                          </HeadFold>
                        ) : null}
                        {redesign ? (
                          <>
                            <HeadFold name="call">
                              <HeaderCallButton slot={callSlot} />
                            </HeadFold>
                            <HeaderCallPanel slot={callSlot} />
                          </>
                        ) : null}
                        {chief ? (
                          <HeadFold name="look">
                            <ChiefOfStaffActions />
                          </HeadFold>
                        ) : null}
                        {task ? (
                          <HeadFold name="task">
                            <Button
                              aria-label="Task details"
                              aria-pressed={isShowingDetails}
                              className={
                                isShowingDetails ? "bg-foreground/5" : undefined
                              }
                              onClick={() =>
                                show(isShowingDetails ? null : "details")
                              }
                              variant="ghost"
                              size="icon"
                            >
                              <IconListDetails className="size-4.5" />
                            </Button>
                          </HeadFold>
                        ) : null}
                        {/*
                         * Add people starts a new shared conversation with this Bot and the people picked,
                         * as ChatGPT and Microsoft Teams start a group chat from a one-to-one chat. This one
                         * stays private. Only for a person the server offers shared conversations to.
                         * On a phone it is Chat options' Start a group, which opens the same dialog.
                         */}
                        {sharedOffered &&
                        channel.data &&
                        !task &&
                        !toolsInOptions ? (
                          <HeadFold name="people">
                            <Button
                              aria-label="Add people"
                              render={
                                // The new design starts the group in place (Start a group); today's goes to New chat.
                                redesign ? (
                                  <Link
                                    from={Route.fullPath}
                                    search={(prev) => ({
                                      ...prev,
                                      startGroup: true,
                                    })}
                                    to="."
                                  />
                                ) : (
                                  <Link
                                    search={{ from: channelId }}
                                    to="/channel/new"
                                  />
                                )
                              }
                              size="icon"
                              variant="ghost"
                            >
                              <IconUserPlus className="size-4.5" />
                            </Button>
                          </HeadFold>
                        ) : null}
                        {toolsInOptions ? null : (
                          <>
                            <HeadFold name="files">
                              <FilesAndLinksButton
                                actions={filesActions}
                                conversationId={
                                  channel.data ? channelId : undefined
                                }
                                onOpenChange={(open) =>
                                  filesPanel
                                    ? filesPanel.setOpen(open)
                                    : show(open ? "files" : null)
                                }
                                open={
                                  filesPanel ? filesPanel.open : isShowingFiles
                                }
                                overPanel={
                                  !filesPanel &&
                                  (isShowingArtifact || isShowingCanvas)
                                }
                              />
                            </HeadFold>
                            <HeadFold name="canvas">
                              <CanvasButton
                                threadId={threadId}
                                open={
                                  canvasPanel
                                    ? canvasPanel.open
                                    : isShowingCanvas
                                }
                                onOpenChange={(open) =>
                                  canvasPanel
                                    ? canvasPanel.setOpen(open)
                                    : show(open ? "canvas" : null)
                                }
                              />
                            </HeadFold>
                          </>
                        )}
                        {toolsInOptions ? null : openComputerPanel &&
                          agentId &&
                          !noComputers ? (
                          <HeadFold name="computer">
                            <ComputerPanelButton
                              botId={agentId}
                              chat={channelId}
                              name={channel?.data?.name}
                            />
                          </HeadFold>
                        ) : (
                          <ComputerChatControls
                            computerId={agentId}
                            noComputers={noComputers}
                            fitsBeside={computerFits}
                            open={isWatching}
                            onOpenChange={(open) => show(open ? "watch" : null)}
                          />
                        )}
                        {/* On a phone, Chat options already has Bot settings. */}
                        {toolsInOptions ? null : (
                          <HeadFold name="settings">
                            <Button
                              aria-label={
                                sidePanel
                                  ? "Bot settings"
                                  : "This conversation's Bot"
                              }
                              aria-expanded={
                                sidePanel ? botSettingsOpen : undefined
                              }
                              aria-pressed={
                                sidePanel ? undefined : classicSettingsOpen
                              }
                              className={
                                classicSettingsOpen
                                  ? "bg-foreground/5"
                                  : undefined
                              }
                              disabled={agentId === undefined}
                              onClick={toggleSettings}
                              variant="ghost"
                              size="icon"
                            >
                              <IconSettings className="size-4.5" />
                            </Button>
                          </HeadFold>
                        )}
                        {/* Show work panels: a Bot's main chat, where it is wide enough (planning.css). */}
                        {workPanels ? <WorkPanelsToggle /> : null}
                        {/* Chat options on a main chat, Subthread options on any other. */}
                        {optionsShown && optionsBot && channel.data ? (
                          <ConversationOptions
                            bot={optionsBot}
                            callSlot={callSlot}
                            channel={channel.data}
                            folded={fold.folded}
                            foldedRows={
                              chief &&
                              (fold.folded.has("lists") ||
                                fold.folded.has("look")) ? (
                                <ChiefOfStaffFoldedRows
                                  lists={fold.folded.has("lists")}
                                  look={fold.folded.has("look")}
                                />
                              ) : null
                            }
                            taskDetails={
                              task
                                ? () =>
                                    show(isShowingDetails ? null : "details")
                                : undefined
                            }
                            tools={{
                              // On a phone the head has none of these; wider, only what it folded.
                              ...(toolsInOptions || fold.folded.has("files")
                                ? {
                                    files: () =>
                                      filesPanel
                                        ? filesPanel.setOpen(true)
                                        : void show("files"),
                                  }
                                : {}),
                              ...(toolsInOptions || fold.folded.has("canvas")
                                ? {
                                    canvas: () =>
                                      canvasPanel
                                        ? canvasPanel.setOpen(true)
                                        : void show("canvas"),
                                  }
                                : {}),
                              ...((toolsInOptions ||
                                fold.folded.has("computer")) &&
                              openComputerPanel &&
                              agentId &&
                              !noComputers
                                ? {
                                    computer: () =>
                                      openComputerPanel({
                                        botId: agentId,
                                        name: channel?.data?.name,
                                        chat: channelId,
                                      }),
                                  }
                                : {}),
                            }}
                          />
                        ) : null}
                        <HeadSearchButton />
                      </div>
                    </InSkinHead>
                  </div>
                </div>
                {/* The new design says it in the message box's notice zone instead (channel-chat). */}
                {!redesign && agentId && channel.data?.agentIds.length === 1 ? (
                  <BotPausedBanner agentId={agentId} />
                ) : null}
                {chief && channel.data ? (
                  <ChiefOfStaffOverConversation />
                ) : null}
                {redesign && channel.data?.main ? (
                  // Keep the chat mounted while the Bot list arrives or the
                  // window changes width. Only the panels come and go.
                  <WorkLane
                    bot={
                      workPanels && leadBot
                        ? { id: leadBot.id, name: leadBot.name }
                        : null
                    }
                    chat={channelId}
                  >
                    {body}
                  </WorkLane>
                ) : (
                  body
                )}
              </div>
            </TranscriptScrollerReport.Provider>
          </DetailPanel>
        </div>
        {redesign && sharedOffered && leadBot ? (
          <StartGroupDialog
            bot={{ id: leadBot.id, name: leadBot.name }}
            from={channelId}
            onOpenChange={(open) =>
              void navigate({
                replace: true,
                search: (previous) => ({
                  ...previous,
                  startGroup: open ? true : undefined,
                }),
              })
            }
            open={startGroup === true}
          />
        ) : null}
      </VoiceCallSlot.Provider>
    </CanvasContext.Provider>
  );
}

/**
 * A channel with exactly one coworker is its CopilotKit chat. One with several is a group, which
 * redirects to its shared transcript at `/group/$channelId`.
 */
function ChannelBody({
  channel,
  intro,
  isPending,
  notHere,
  waitingForOpenBot,
  failure,
}: {
  channel: AgentChannel | undefined;
  /** The transcript's top in place of the Bot's intro (`ChannelChat`'s `intro`). */
  intro?: ReactNode;
  isPending: boolean;
  /** The organization the person works in answered it isn't there (`useConversationElsewhere`). */
  notHere: ConversationNotHere | undefined;
  /** The connection line shows: the read waits for OpenBot, however long that takes. */
  waitingForOpenBot: boolean;
  /**
   * What to say when there is no conversation to draw (`conversationLoadFailure`), through the
   * shared rule so OpenBot holding off is said calmly (lib/load-failure.tsx).
   */
  failure: ReactNode;
}) {
  // A recent conversation's copy on this device is read first, so it draws the moment the chat mounts.
  const keptReady = useKeptTranscriptReady(channel?.threadId);
  if (isPending) {
    // Nothing while the channel loads: a placeholder inside a local round-trip is a flicker. While
    // OpenBot can't be reached the wait has no end in sight, and the line above already says why.
    return waitingForOpenBot ? (
      <p className="p-8 text-sm text-muted-foreground">
        This conversation will show here when OpenBot answers.
      </p>
    ) : null;
  }
  // Nothing while another organization of the person's is asked for it, or the app moves there.
  if (notHere === "looking") return null;
  if (notHere === "gone") return <ConversationGone />;
  if (heldLooking(notHere)) return <ConversationHeld notHere={notHere} />;
  if (failure || !channel) {
    return (
      <p className="p-8 text-sm text-destructive" role="alert">
        {failure ?? conversationLoadFailure(undefined)}
      </p>
    );
  }

  const runtimeAgentId = opensAsGroup(channel)
    ? undefined
    : channel.agentIds[0];
  // Two or more Bots, or a shared conversation, has its own shared transcript. Every link to a
  // channel lands here, so this is the one redirect they all need. The message a link names
  // (`#message-<id>`, `conversationAt`) goes with it, so the group lands there too.
  if (!runtimeAgentId) {
    return (
      <Navigate
        hash={true}
        params={{ channelId: channel.id }}
        replace
        to="/group/$channelId"
      />
    );
  }

  // A moment at most: storage that is slow to answer only means the conversation opens without it.
  if (!keptReady) return null;

  /*
   * Remount on channel changes so CopilotKit agent/thread state cannot leak between channels. And on
   * a change of its Bot, which moves it to the new Bot's thread: the chat starts over there, with the
   * whole conversation read from that thread and sent to the new Bot.
   */
  return (
    <ChannelChat
      channel={channel}
      intro={intro}
      key={`${channel.id}:${channel.threadId}`}
      runtimeAgentId={runtimeAgentId}
    />
  );
}
