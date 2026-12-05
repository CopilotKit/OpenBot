import { IconListDetails, IconSettings } from "@/components/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createFileRoute,
  Navigate,
  Outlet,
  useMatch,
  useRouter,
} from "@tanstack/react-router";
import { motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { AgentProfile } from "@/components/agents/agent-profile";
import { ConversationApprovals } from "@/components/approvals/inline-approval";
import {
  ARTIFACT_PANEL_WIDTH,
  ArtifactPanelViewer,
  artifactPanelSearch,
} from "@/components/artifacts/artifact-panel";
import { ArtifactPanelTitle } from "@/components/artifacts/viewer/artifact-viewer";
import { BotPausedBanner } from "@/components/bot-profile/pause-banner";
import { ChannelAvatar } from "@/components/channels/avatar";
import { ChannelChat } from "@/components/channels/channel-chat";
import { ConversationActions } from "@/components/channels/conversation-actions";
import {
  type OpenSubtask,
  OpenSubtaskContext,
} from "@/components/channels/open-subtask";
import { ComputerChatControls } from "@/components/computer/computer-controls";
import { ComputerViewPanel } from "@/components/computer/computer-panel";
import { useCardsFirst } from "@/components/computer/use-cards-first";
import {
  DetailPanel,
  detailFitsBeside,
} from "@/components/layout/detail-panel";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { TaskDetails } from "@/components/tasks/task-details";
import { Button } from "@/components/ui/button";
import { agentQueryOptions } from "@/lib/agents/queries";
import { conversationLoadFailure } from "@/lib/channels/load-failure";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import {
  type AgentChannel,
  channelQueryOptions,
  listedChannel,
} from "@/lib/channels/queries";
import { useOpenComputerOnRequest } from "@/lib/computers/panel-view";
import { useNoBotComputers } from "@/lib/deployment/queries";
import { useConnectionLost } from "@/lib/desktop/connection-lost";
import { loadFailure } from "@/lib/load-failure";
import { EASE_OUT } from "@/lib/motion";
import { useOrganizationChoices } from "@/lib/organizations/queries";
import { loadFirstScreen } from "@/lib/route-data";
import { taskListQueryOptions } from "@/lib/tasks/queries";

const chatSearchSchema = z.object({
  settings: z.boolean().optional(),
  /** Opens the Bot's screen in the shared detail pane. */
  watch: z.boolean().optional(),
  /** Opens a task's details (who ran it, what it read and made) in the shared detail pane. */
  details: z.boolean().optional(),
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
  loader: ({ context, params }) =>
    loadFirstScreen(context.queryClient, [
      channelQueryOptions(params.channelId),
    ]),
  component: RouteComponent,
});

function RouteComponent() {
  const { channelId } = Route.useParams();
  const { settings, watch, details, artifact, artifactVersion } =
    Route.useSearch();
  const channel = useQuery(channelQueryOptions(channelId));
  /*
   * While the conversation's own read is on its way, it is named from the sidebar's list when the
   * list has it: for as long as OpenBot can't be reached that read waits, and the header stayed bare.
   */
  const listed = listedChannel(useQueryClient(), channelId);
  const named = channel.data ?? listed;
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
  const navigate = Route.useNavigate();
  const isSettingsOpen = settings === true;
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
  // A task's own conversation: its details open beside it.
  const { data: task } = useQuery({
    ...taskListQueryOptions(),
    select: (tasks) => tasks.find((one) => one.channelId === channelId),
  });
  const isShowingDetails = details === true && task !== undefined;
  /** Channel routing currently supports one coworker. */
  const agentId = channel.data?.agentIds[0];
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

  // A command in the chat clicked opens the Computer on its terminal.
  useOpenComputerOnRequest(agentId, () => show("watch"));

  // An artifact opened from a card in the conversation, in the same pane.
  const isShowingArtifact = artifact !== undefined;

  /*
   * A SUBTASK OPENS IN PLACE OF THE CONVERSATION, AT AN ADDRESS OF ITS OWN
   * (`$channelId.subtask.$toolCallId.tsx`), as a subagent opens in the coding agents that have them:
   * its conversation, read whole, and a way back. The conversation stays drawn under it, inert, so
   * Back finds it as it was left, its turn still running.
   */
  const subtaskOpen = useMatch({
    from: "/_authed/_app/channel/$channelId/subtask/$toolCallId",
    shouldThrow: false,
  })?.params.toolCallId;
  const router = useRouter();
  /*
   * The subtask the person went into, whose row takes the focus back when they come back. Found by
   * its address, not kept from the press: Safari doesn't focus a link it clicks, and a row in "See
   * all" is gone with its dialog, while its row in the conversation is where it was.
   */
  const wentInto = useRef<string | null>(null);
  const opens = useMemo((): OpenSubtask => {
    const hrefOf = (toolCallId: string) =>
      router.buildLocation({
        to: "/channel/$channelId/subtask/$toolCallId",
        params: { channelId, toolCallId },
      }).href;
    return {
      hrefOf,
      open: (toolCallId) => {
        wentInto.current = hrefOf(toolCallId);
        void navigate({
          to: "/channel/$channelId/subtask/$toolCallId",
          params: { channelId, toolCallId },
          search: (previous) => previous,
          state: { subtaskFromConversation: true },
        });
      },
    };
  }, [channelId, navigate, router]);
  useEffect(() => {
    if (subtaskOpen !== undefined || wentInto.current === null) return;
    const href = wentInto.current;
    wentInto.current = null;
    const row = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-slot="conversation"] a[href]',
      ),
    ].find((link) => link.getAttribute("href") === href);
    // Where it was: the conversation kept its scroll, and the focus doesn't move it.
    row?.focus({ preventScroll: true });
  }, [subtaskOpen]);

  // Settings, watch, a task's details and an artifact share one pane; opening one clears the others' URL flags.
  const show = (next: "settings" | "watch" | "details" | null) => {
    return navigate({
      search: (previous) => ({
        ...previous,
        settings: next === "settings" ? true : undefined,
        watch: next === "watch" ? true : undefined,
        details: next === "details" ? true : undefined,
        artifact: undefined,
        artifactVersion: undefined,
      }),
    });
  };

  return (
    <DetailPanel
      onClose={() => show(null)}
      open={
        isShowingArtifact ||
        ((isSettingsOpen || isWatching || isShowingDetails) &&
          agentId !== undefined)
      }
      detailWidth={
        isShowingArtifact
          ? ARTIFACT_PANEL_WIDTH
          : isWatching
            ? SCREEN_PANEL_WIDTH
            : undefined
      }
      onRoomChange={(room) =>
        setComputerFits(detailFitsBeside(room, SCREEN_PANEL_WIDTH))
      }
      title={
        isShowingArtifact ? (
          <ArtifactPanelTitle artifactId={artifact} />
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
                search: (previous) => ({ ...previous, artifactVersion: next }),
                replace: true,
              })
            }
            version={artifactVersion}
          />
        ) : agentId === undefined ? null : isShowingDetails && task ? (
          <TaskDetails task={task} />
        ) : isWatching ? (
          // Manual watch remains active even when there is no current browser action.
          <ComputerViewPanel agentId={agentId} name={channel?.data?.name} />
        ) : (
          <AgentProfile
            agentId={agentId}
            footer={
              channel.data ? (
                <ConversationActions
                  channelId={channelId}
                  leave={() => navigate({ to: "/" })}
                />
              ) : null
            }
          />
        )
      }
    >
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col"
          data-slot="conversation"
          inert={subtaskOpen !== undefined}
        >
          <div className="flex flex-col">
            <div
              className="min-h-12 border-b border-border sticky top-0 flex flex-row items-center justify-between px-3 py-2 gap-2"
              data-slot="conversation-header"
            >
              {/* Keyed on the displayed name so cold channel loads animate the resolved name, not the id. */}
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <SidebarToggle />
                <motion.div
                  animate={{ opacity: 1 }}
                  className="shrink-0"
                  initial={headingEnters ? { opacity: 0 } : false}
                  key={`avatar:${named?.name ?? channelId}`}
                  transition={{
                    duration: HEADING_ENTRANCE_SECONDS,
                    ease: EASE_OUT,
                  }}
                >
                  <ChannelAvatar
                    participantIds={named?.agentIds ?? []}
                    size={22}
                  />
                </motion.div>
                <motion.span
                  animate={
                    prefersReducedMotion
                      ? { opacity: 1 }
                      : { opacity: 1, transform: "translateY(0px)" }
                  }
                  className="min-w-0 text-sm tracking-tight truncate"
                  title={named?.name}
                  initial={
                    !headingEnters
                      ? false
                      : prefersReducedMotion
                        ? { opacity: 0 }
                        : { opacity: 0, transform: HEADING_ENTRANCE_OFFSET }
                  }
                  key={`name:${named?.name ?? channelId}`}
                  transition={{
                    duration: HEADING_ENTRANCE_SECONDS,
                    ease: EASE_OUT,
                  }}
                >
                  {/* Nothing while it loads, unless the list names it; one that could not load is still a conversation. */}
                  {named?.name ?? (channel.error ? "Conversation" : null)}
                </motion.span>
              </div>
              <div className="flex shrink-0 flex-row gap-1.5">
                {task ? (
                  <Button
                    aria-label="Task details"
                    aria-pressed={isShowingDetails}
                    className={isShowingDetails ? "bg-foreground/5" : undefined}
                    onClick={() => show(isShowingDetails ? null : "details")}
                    variant="ghost"
                    size="icon"
                  >
                    <IconListDetails className="size-4.5" />
                  </Button>
                ) : null}
                <ComputerChatControls
                  computerId={agentId}
                  noComputers={noComputers}
                  fitsBeside={computerFits}
                  open={isWatching}
                  onOpenChange={(open) => show(open ? "watch" : null)}
                />
                <Button
                  aria-label="This conversation's Bot"
                  aria-pressed={isSettingsOpen}
                  className={isSettingsOpen ? "bg-foreground/5" : undefined}
                  disabled={agentId === undefined}
                  onClick={() => show(isSettingsOpen ? null : "settings")}
                  variant="ghost"
                  size="icon"
                >
                  <IconSettings className="size-4.5" />
                </Button>
              </div>
            </div>
          </div>
          {agentId && channel.data?.agentIds.length === 1 ? (
            <BotPausedBanner agentId={agentId} />
          ) : null}
          <OpenSubtaskContext.Provider value={opens}>
            <ChannelBody
              channel={channel.data}
              isPending={channel.isPending}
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
          </OpenSubtaskContext.Provider>
        </div>
        {/* A subtask's page, over the conversation it was started in. */}
        <Outlet />
      </div>
    </DetailPanel>
  );
}

/**
 * A channel with exactly one coworker is its CopilotKit chat. One with several is a group, which
 * redirects to its shared transcript at `/group/$channelId`.
 */
function ChannelBody({
  channel,
  isPending,
  waitingForOpenBot,
  failure,
}: {
  channel: AgentChannel | undefined;
  isPending: boolean;
  /** The connection line shows: the read waits for OpenBot, however long that takes. */
  waitingForOpenBot: boolean;
  /**
   * What to say when there is no conversation to draw (`conversationLoadFailure`), through the
   * shared rule so OpenBot holding off is said calmly (lib/load-failure.tsx).
   */
  failure: ReactNode;
}) {
  if (isPending) {
    // Nothing while the channel loads: a placeholder inside a local round-trip is a flicker. While
    // OpenBot can't be reached the wait has no end in sight, and the line above already says why.
    return waitingForOpenBot ? (
      <p className="p-8 text-sm text-muted-foreground">
        This conversation will show here when OpenBot answers.
      </p>
    ) : null;
  }
  if (failure || !channel) {
    return (
      <p className="p-8 text-sm text-destructive" role="alert">
        {failure ?? conversationLoadFailure(undefined)}
      </p>
    );
  }

  const runtimeAgentId =
    channel.agentIds.length === 1 ? channel.agentIds[0] : undefined;
  // Two or more Bots is a group conversation, with its own shared transcript. Every link to a
  // channel lands here, so this is the one redirect they all need.
  if (!runtimeAgentId) {
    return (
      <Navigate
        params={{ channelId: channel.id }}
        replace
        to="/group/$channelId"
      />
    );
  }

  // Remount on channel changes so CopilotKit agent/thread state cannot leak between channels.
  return (
    <ChannelChat
      channel={channel}
      key={channel.id}
      runtimeAgentId={runtimeAgentId}
    />
  );
}
