import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { z } from "zod";
import {
  ARTIFACT_PANEL_WIDTH,
  ArtifactPanelViewer,
  artifactPanelSearch,
} from "@/components/artifacts/artifact-panel";
import { ArtifactPanelTitle } from "@/components/artifacts/viewer/artifact-viewer";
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
  type ConversationNotHere,
  useConversationElsewhere,
} from "@/components/channels/conversation-gone";
import { GroupChat } from "@/components/channels/group-chat";
import { GroupPeopleButton } from "@/components/channels/group-people";
import { HereNow } from "@/components/channels/here-now";
import {
  DetailPanel,
  detailFitsBeside,
} from "@/components/layout/detail-panel";
import { NoAccessState } from "@/components/layout/frame-state";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { SharedHeading } from "@/components/shared-chat/shared-heading";
import { PeopleLineOpener } from "@/components/shared-conversation/people-line-opener";
import type { ConversationAudience } from "@/lib/api/generated/model";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import { channelQueryOptions } from "@/lib/channels/queries";
import { type ChatPlace, showInChat } from "@/lib/channels/show-in-chat";
import { useRedesign, useSharedConversations } from "@/lib/deployment/queries";
import { groupQueryOptions } from "@/lib/groups";
import { useOpensFromHere } from "@/lib/history-trail";
import { refusedAccess } from "@/lib/no-access";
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
  /*
   * The frame's denied state, in place of the whole page: one the server refused this person, and,
   * for someone offered shared conversations, one it no longer finds for them (taken out, or deleted:
   * the server says not found alike, so it is the access-lost page that covers both).
   */
  if (
    redesign &&
    (refusedAccess(channel.error) ||
      (offered && (notHere === "gone" || notHere === "unknown")))
  )
    return <NoAccessState thing="conversation" />;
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
          channelId={channelId}
          name={channel.data?.name}
          agentIds={channel.data?.agentIds ?? []}
          audience={channel.data?.audience}
          notHere={notHere}
          offered={offered}
          shared={shared}
          threadId={channel.data?.threadId}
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
  channelId,
  name,
  agentIds,
  audience,
  notHere,
  filesButton,
  offered,
  shared,
  threadId,
}: {
  channelId: string;
  name: string | undefined;
  agentIds: string[];
  /** Bot Admin: whether it reaches its Bots' audience, for the private marker. */
  audience: ConversationAudience | undefined;
  notHere: ConversationNotHere | undefined;
  /** Shared conversations are offered to this person, so a gone one may be one they were taken out of. */
  offered: boolean;
  /** Files and links, at the end of the header, as in a conversation with one Bot. */
  filesButton: ReactNode;
  /** A shared conversation, offered to this person: its people, who's here, and live turns. */
  shared: boolean;
  /** The person's own thread in it. */
  threadId: string | undefined;
}) {
  const redesign = useRedesign();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        className="@container/conversation-header sticky top-0 flex flex-row gap-1.5 min-h-12 items-center px-3 py-2 md:min-h-14 md:px-5"
        data-slot="conversation-header"
      >
        <SidebarToggle />
        {redesign ? (
          <SharedHeading name={name ?? "Group"} />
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
         * In the new design a shared conversation's people open from "N people · M Bots" at the top of
         * its transcript (`PeopleLineOpener`), so the header doesn't offer them twice.
         */}
        {redesign && shared ? null : (
          <GroupPeopleButton channelId={channelId} shared={shared} />
        )}
        <div className="ml-auto flex shrink-0 flex-row items-center gap-1.5">
          {/* Who else has it open: a shared conversation's people only. */}
          <HereNow channelId={channelId} enabled={shared} />
          {filesButton}
        </div>
      </div>
      {agentIds.map((agentId) => (
        <BotPausedBanner agentId={agentId} key={agentId} />
      ))}
      {notHere === "looking" ? null : notHere === "gone" ||
        (offered && notHere === "unknown") ? (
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
            redesign && shared ? (
              <PeopleLineOpener channelId={channelId} title={name} />
            ) : undefined
          }
          key={channelId}
          shared={shared}
          threadId={threadId}
        />
      )}
    </div>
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
  const botAdmin = useBotAdmin();
  const group = useQuery({
    ...groupQueryOptions(channelId, { shared }),
    refetchInterval: false,
    enabled: botAdmin,
  });
  const me = useQuery(currentUserQueryOptions()).data;
  if (!botAdmin) return null;
  // Only a conversation that is private, or a shared one, says who it reaches.
  if (!audience.private && !shared) return null;
  const starter =
    group.data?.people.some(
      (person) => person.creator && person.userId === me?.id,
    ) ?? false;
  return (
    <ConversationPrivacy
      audience={audience}
      botName={group.data?.bots[0]?.name || "this Bot"}
      conversationId={channelId}
      starter={starter}
    />
  );
}
