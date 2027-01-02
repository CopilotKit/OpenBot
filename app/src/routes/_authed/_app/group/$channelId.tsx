import { CHECKS_SAID } from "@openbot/shared/coordinator";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  ARTIFACT_PANEL_WIDTH,
  ArtifactPanelViewer,
  artifactPanelSearch,
} from "@/components/artifacts/artifact-panel";
import { ArtifactPanelTitle } from "@/components/artifacts/viewer/panel-title";
import { ConversationPrivacy } from "@/components/bot-admin/sharing/conversation-privacy";
import { BotPausedBanner } from "@/components/bot-profile/pause-banner";
import { AccessLost } from "@/components/channels/access-lost";
import { ChannelAvatar } from "@/components/channels/avatar";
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
import { GroupChat } from "@/components/channels/group-chat";
import { GroupKnownBots } from "@/components/channels/group-known-bots";
import { GroupPeopleButton } from "@/components/channels/group-people";
import { HereNow } from "@/components/channels/here-now";
import { IconArrowLeft } from "@/components/icons";
import {
  DetailPanel,
  detailFitsBeside,
} from "@/components/layout/detail-panel";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { HeadFold, useHeadFold } from "@/components/main-chat/head-fold";
import {
  BACK,
  BackFace,
  SubthreadHeading,
} from "@/components/main-chat/main-chat-heading";
import { HeadSearchButton } from "@/components/navigation/head-search-button";
import { useInNewFrame } from "@/components/redesign-shell/side-panel/side-panel";
import { GroupOptions } from "@/components/shared-conversation/group-options";
import { PeopleLineOpener } from "@/components/shared-conversation/people-line-opener";
import type { ConversationAudience } from "@/lib/api/generated/model";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { useAccessReturns } from "@/lib/channels/access-returns";
import { subthreadTitle } from "@/lib/channels/label";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import { type AgentChannel, channelQueryOptions } from "@/lib/channels/queries";
import { type ChatPlace, showInChat } from "@/lib/channels/show-in-chat";
import { useTitledChannel } from "@/lib/channels/use-titled-channel";
import { BACK_HOME, useWayBack } from "@/lib/channels/way-back";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { ClientError } from "@/lib/client";
import { useRedesign, useSharedConversations } from "@/lib/deployment/queries";
import { groupQueryOptions } from "@/lib/groups";
import { useOpensFromHere } from "@/lib/history-trail";
import { useOpenMainChat } from "@/lib/main-chat/mutations";
import { loadFirstScreen } from "@/lib/route-data";

/** A conversation with several Bots. The channel is an ordinary channel with more than one Bot. */
export const Route = createFileRoute("/_authed/_app/group/$channelId")({
  staticData: { arrival: "conversation" },
  validateSearch: z.object({
    ...artifactPanelSearch,
    /** Opens the group's Files and links beside it (conversation-files.tsx). */
    files: z.boolean().optional(),
  }),
  // Only the group's own record, never its history, so a sidebar hover can't pull a transcript. A gone
  // group's error reaches the page, not the router's error screen.
  loader: ({ context, params }) =>
    loadFirstScreen(context.queryClient, [
      channelQueryOptions(params.channelId),
    ]),
  component: RouteComponent,
});

function RouteComponent() {
  const { channelId } = Route.useParams();
  const { artifact, artifactVersion, files } = Route.useSearch();
  const navigate = Route.useNavigate();
  const channel = useQuery(channelQueryOptions(channelId));
  // A shared conversation draws its people, who's here and its live turns only for a person the
  // server offers them to. Anyone else, and any older server, gets today's group screen.
  const offered = useSharedConversations();
  const shared = offered && channel.data?.shared === true;
  // Not where the person works: opened in their organization that has it, or said to be gone.
  const notHere = useConversationElsewhere(channelId, channel.error);
  /*
   * OUT OF IT: opened after being taken out (the conversation itself is refused), or taken out while
   * it is open (its transcript is refused; the live reply's close reads it again at once). The page
   * says they no longer have access, shows nothing of the conversation at its top, and comes back by
   * itself when they are let back in (`useAccessReturns`).
   */
  const transcript = useQuery({
    ...groupQueryOptions(channelId, { shared }),
    enabled: false,
  });
  const out =
    notHere === "gone" ||
    (offered && notHere === "unknown") ||
    (shared && isNotFound(transcript.error));
  useAccessReturns(channelId, out);
  // Back in, the transcript starts again from nothing: its live replies were left for good.
  const round = useRoundsBackIn(out);
  const redesign = useRedesign();
  useMarkOpenChannelRead(channelId);
  const opensFromHere = useOpensFromHere();
  // The group's Files and links, beside it, as in a conversation with one Bot; an artifact wins.
  const isShowingFiles = files === true && artifact === undefined;
  const [filesFit, setFilesFit] = useState(true);
  const showFiles = (open: boolean) =>
    void navigate({
      search: (previous) => ({
        ...previous,
        files: open ? true : undefined,
        artifact: undefined,
        artifactVersion: undefined,
      }),
    });
  const filesActions = {
    openArtifact: (id: string) =>
      void navigate({
        search: (previous) => ({
          ...previous,
          files: undefined,
          artifact: id,
          artifactVersion: undefined,
        }),
      }),
    showInChat: (place: ChatPlace) => {
      if (isShowingFiles && !filesFit) showFiles(false);
      showInChat(channelId, place);
    },
  };
  // In the new design a conversation that is gone is the frame's unavailable state, in place of the
  // whole page. Someone offered shared conversations is told they no longer have access (`GroupBody`).
  if (redesign && !offered && notHere === "gone") return <ConversationGone />;
  // An artifact a Bot made here opens beside the transcript, as in a conversation with one Bot.
  return (
    // A page opened by a press in here goes back to it (lib/history-trail.ts). No box, no layout.
    <div className="contents" onClickCapture={opensFromHere}>
      <DetailPanel
        onRoomChange={(room) => setFilesFit(detailFitsBeside(room))}
        detail={
          isShowingFiles ? (
            <FilesAndLinksPanel
              actions={filesActions}
              conversationId={channelId}
            />
          ) : artifact ? (
            <ArtifactPanelViewer
              artifactId={artifact}
              onVersionChange={(next) =>
                void navigate({
                  replace: true,
                  search: (previous) => ({
                    ...previous,
                    artifactVersion: next,
                  }),
                })
              }
              version={artifactVersion}
            />
          ) : null
        }
        detailWidth={isShowingFiles ? undefined : ARTIFACT_PANEL_WIDTH}
        onClose={() => showFiles(false)}
        open={artifact !== undefined || isShowingFiles}
        title={
          isShowingFiles ? (
            <span className="truncate px-2 font-medium text-sm">
              {FILES_AND_LINKS}
            </span>
          ) : artifact ? (
            <ArtifactPanelTitle artifactId={artifact} />
          ) : undefined
        }
      >
        <GroupBody
          channel={channel.data}
          channelId={channelId}
          name={channel.data?.name}
          agentIds={channel.data?.agentIds ?? []}
          audience={channel.data?.audience}
          notHere={notHere}
          offered={offered}
          out={out}
          round={round}
          shared={shared}
          threadId={channel.data?.threadId}
          openFiles={() => showFiles(true)}
          filesButton={
            <FilesAndLinksButton
              actions={filesActions}
              conversationId={channel.data ? channelId : undefined}
              onOpenChange={showFiles}
              open={isShowingFiles}
              overPanel={artifact !== undefined}
            />
          }
        />
      </DetailPanel>
    </div>
  );
}

function GroupBody({
  channel,
  channelId,
  name,
  agentIds,
  audience,
  notHere,
  filesButton,
  openFiles,
  offered,
  out,
  round,
  shared,
  threadId,
}: {
  /** The conversation, once read: its title and its lead Bot head it in the new design. */
  channel: AgentChannel | undefined;
  channelId: string;
  name: string | undefined;
  agentIds: string[];
  /** Bot Admin: whether it reaches its Bots' audience, for the private marker. */
  audience: ConversationAudience | undefined;
  notHere: ConversationNotHere | undefined;
  /** Shared conversations are offered to this person, so a gone one may be one they were taken out of. */
  offered: boolean;
  /** The person is out of it: nothing of it at the top, as the design draws a page without access. */
  out: boolean;
  /** How many times the person has come back in while it was open; the transcript starts again. */
  round: number;
  /** Files and links, at the end of the header, as in a conversation with one Bot. */
  filesButton: ReactNode;
  /** Opens Files and links, for its row in the options once the head has folded its button. */
  openFiles: () => void;
  /** A shared conversation, offered to this person: its people, who's here, and live turns. */
  shared: boolean;
  /** The person's own thread in it. */
  threadId: string | undefined;
}) {
  const redesign = useRedesign();
  const inNewFrame = useInNewFrame();
  // Where Subthread options are drawn, what doesn't fit folds into them, as a chat's head does.
  const optionsShown = redesign && inNewFrame && channel !== undefined && !out;
  const fold = useHeadFold(optionsShown);
  // Keep private or Share again, for whoever started it: a row of the options once folded.
  const reach = useGroupReach(channelId, audience, shared);
  const privacyChange =
    reach?.starter && audience?.shareable
      ? { private: audience.private }
      : undefined;
  return (
    // Every Bot in it drawn in its own colours, a colleague's included (group-known-bots.tsx).
    <GroupKnownBots channelId={channelId} shared={shared}>
      <div className="flex h-full min-h-0 flex-col">
        <div
          className="@container/conversation-header sticky top-0 flex flex-row gap-1.5 min-h-12 items-center px-3 py-2 md:min-h-14 md:px-5"
          data-slot="conversation-header"
          ref={fold.ref}
        >
          <SidebarToggle />
          {/*
           * OUT OF IT, NOTHING OF IT: not its name, its Bots, its privacy, who is in it or its files, as
           * the design takes every action away from someone without access. The page below says why.
           */}
          {out ? null : (
            <>
              {redesign ? (
                <GroupHeading channel={channel} />
              ) : (
                <>
                  <ChannelAvatar participantIds={agentIds} size={24} />
                  <span className="min-w-0 truncate font-medium text-sm">
                    {name ?? "Group"}
                  </span>
                </>
              )}
              {audience ? (
                <GroupPrivacy
                  audience={audience}
                  channelId={channelId}
                  shared={shared}
                />
              ) : null}
              {/*
               * In the new design the people of a shared conversation and of a group alike open from
               * "N people · M Bots" at the top of its transcript (`PeopleLineOpener`), the design's one
               * People panel, so the header doesn't offer them twice.
               */}
              {redesign ? null : (
                <GroupPeopleButton channelId={channelId} shared={shared} />
              )}
              <div className="ml-auto flex shrink-0 flex-row items-center gap-1.5">
                {/* Who else has it open: a shared conversation's people only. */}
                <HereNow channelId={channelId} enabled={shared} />
                {/* Folded into Subthread options where it doesn't fit, in HEAD_FOLD_ORDER (head-fold.tsx). */}
                <HeadFold name="files">{filesButton}</HeadFold>
                <HeadSearchButton />
                {/* Subthread options, last in the head as the design puts them (its `#chatMore`). */}
                {optionsShown && channel ? (
                  <GroupOptions
                    channel={channel}
                    folded={fold.folded}
                    openFiles={openFiles}
                    privacyChange={privacyChange}
                    shared={shared}
                  />
                ) : null}
              </div>
            </>
          )}
        </div>
        {out
          ? null
          : agentIds.map((agentId) => (
              <BotPausedBanner agentId={agentId} key={agentId} />
            ))}
        {notHere === "looking" ? null : heldLooking(notHere) ? (
          <ConversationHeld notHere={notHere} />
        ) : notHere === "gone" || (offered && notHere === "unknown") ? (
          /*
           * TAKEN OUT, OPENED AGAIN. The server answers not found alike for a conversation the person
           * was taken out of and one that was deleted, and a reload no longer knows it was shared. To
           * someone offered shared conversations it says they no longer have access, which covers both,
           * not "was deleted", which was wrong for Ines in the end-to-end run. Slack and Google Docs
           * open a link to something taken from you on a "no access" page the same way. So too when
           * looking for it in their other organizations failed: not found here is the answer.
           */
          offered ? (
            <AccessLost />
          ) : (
            <ConversationGone />
          )
        ) : (
          // Remounted per channel so one group's transcript never flashes in another.
          <GroupChat
            channelId={channelId}
            contextLine={
              // The people line opens in the frame's side panel: drawn only inside the frame.
              inNewFrame ? (
                <PeopleLineOpener channelId={channelId} shared={shared} />
              ) : undefined
            }
            key={`${channelId}:${round}`}
            shared={shared}
            threadId={threadId}
          />
        )}
      </div>
    </GroupKnownBots>
  );
}

/** The server doesn't find it for this person: deleted, or they're no longer in it. */
const isNotFound = (error: unknown) =>
  error instanceof ClientError && error.status === 404;

/** Counts each time the person comes back in while the page is open. */
function useRoundsBackIn(out: boolean): number {
  const [round, setRound] = useState(0);
  const wasOut = useRef(out);
  useEffect(() => {
    if (wasOut.current && !out) setRound((now) => now + 1);
    wasOut.current = out;
  }, [out]);
  return round;
}

/**
 * The top of a group or a shared conversation in the new design, as the design heads a group
 * subthread: Back to its lead Bot (the person's own main chat with it, as the prototype's Back goes to
 * `rails[bot].main`), an arrow, then the conversation's title. Back goes by the one rule
 * (`useWayBack`): the Bot it was started with, or where the person can't use that one (somebody
 * else's private Bot), the first of its Bots they can. None theirs, Back to Home: every conversation
 * a person can open gives them a way back, and it never names a Bot they can't use.
 */
function GroupHeading({
  channel: read,
}: {
  channel: AgentChannel | undefined;
}) {
  // Named as the list names it, or by the read itself on a direct visit (`useTitledChannel`).
  const channel = useTitledChannel(read);
  // Where its Back goes for this reader (`useWayBack`, the one rule the options read too).
  const back = useWayBack(channel?.agentIds);
  const profile = back?.kind === "bot" ? back.bot : undefined;
  // Named by the one rule every screen names a Bot by (`Listed.shown`), once that rule is known.
  const listed = useListedBot();
  const lead =
    profile && listed.ready
      ? listed.shown({
          id: profile.id,
          name: profile.name,
          seed: profile.avatarSeed,
          finish: profile.finish ?? null,
        })
      : undefined;
  const openMainChat = useOpenMainChat();
  if (!channel) return <div className="min-w-0 flex-1" />;
  return (
    <SubthreadHeading
      back={
        lead?.checks ? (
          // The checks across Bots have no chat to go back to: what they found is in the Inbox.
          <Link
            aria-label={CHECKS_SAID.back}
            className={BACK}
            data-phone-back=""
            title={CHECKS_SAID.back}
            to={CHECKS_SAID.backPath}
          >
            <IconArrowLeft
              aria-hidden
              className="size-4 text-muted-foreground phone:size-5"
            />
          </Link>
        ) : lead ? (
          <button
            aria-label={`Back to ${lead.name}`}
            className={BACK}
            // A phone's swipe in from the left edge presses this (lib/phone/edge-back.ts).
            data-phone-back=""
            disabled={openMainChat.pending}
            onClick={() => void openMainChat.open(lead.id)}
            title={`Back to ${lead.name}`}
            type="button"
          >
            <BackFace bot={lead} />
          </button>
        ) : back?.kind === "came-from" ? (
          // None of its Bots is theirs: back where its list is, never a Bot they can't open.
          <Link
            aria-label={BACK_HOME.label}
            className={BACK}
            data-phone-back=""
            title={BACK_HOME.label}
            to={BACK_HOME.to}
          >
            <IconArrowLeft
              aria-hidden
              className="size-4 text-muted-foreground phone:size-5"
            />
          </Link>
        ) : null
      }
      title={subthreadTitle(channel)}
    />
  );
}

/**
 * Bot Admin's private marker on a group, or who a shared conversation reaches, with Keep private
 * or Share again for the person who started it. Nothing outside Bot Admin.
 */
function GroupPrivacy({
  channelId,
  audience,
  shared,
}: {
  channelId: string;
  audience: ConversationAudience;
  shared: boolean;
}) {
  const reach = useGroupReach(channelId, audience, shared);
  if (!reach) return null;
  return (
    <ConversationPrivacy
      audience={audience}
      conversationId={channelId}
      starter={reach.starter}
      withPeople={shared}
    />
  );
}

/**
 * Whether the group says who it reaches (Bot Admin, on one that is private or shared), and whether
 * the person reading started it: undefined where it says nothing. Which Bots it reaches the people
 * of is the server's to say (`audience.sharedBy`), never its first member.
 */
function useGroupReach(
  channelId: string,
  audience: ConversationAudience | undefined,
  shared: boolean,
): { starter: boolean } | undefined {
  const botAdmin = useBotAdmin();
  const group = useQuery({
    ...groupQueryOptions(channelId, { shared }),
    refetchInterval: false,
    enabled: botAdmin,
  });
  const me = useQuery(currentUserQueryOptions()).data;
  if (!botAdmin || !audience) return undefined;
  // Only a conversation that is private, or a shared one, says who it reaches.
  if (!audience.private && !shared) return undefined;
  return {
    starter:
      group.data?.people.some(
        (person) => person.creator && person.userId === me?.id,
      ) ?? false,
  };
}
