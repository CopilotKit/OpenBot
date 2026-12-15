import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  ARTIFACT_PANEL_WIDTH,
  ArtifactPanelViewer,
  artifactPanelSearch,
} from "@/components/artifacts/artifact-panel";
import { ArtifactPanelTitle } from "@/components/artifacts/viewer/artifact-viewer";
import { BotPausedBanner } from "@/components/bot-profile/pause-banner";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  ConversationGone,
  type ConversationNotHere,
  useConversationElsewhere,
} from "@/components/channels/conversation-gone";
import { GroupChat } from "@/components/channels/group-chat";
import { GroupPeopleButton } from "@/components/channels/group-people";
import { DetailPanel } from "@/components/layout/detail-panel";
import { ShellBackButton } from "@/components/layout/native-shell-back";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import { channelQueryOptions } from "@/lib/channels/queries";
import { useOpensFromHere } from "@/lib/history-trail";
import { loadFirstScreen } from "@/lib/route-data";

/** A conversation with several Bots. The channel is an ordinary channel with more than one Bot. */
export const Route = createFileRoute("/_authed/_app/group/$channelId")({
  staticData: { arrival: "conversation" },
  validateSearch: z.object(artifactPanelSearch),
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
  const { artifact, artifactVersion } = Route.useSearch();
  const navigate = Route.useNavigate();
  const channel = useQuery(channelQueryOptions(channelId));
  // Not where the person works: opened in their organization that has it, or said to be gone.
  const notHere = useConversationElsewhere(channelId, channel.error);
  useMarkOpenChannelRead(channelId);
  const opensFromHere = useOpensFromHere();
  // An artifact a Bot made here opens beside the transcript, as in a conversation with one Bot.
  return (
    // A page opened by a press in here goes back to it (lib/history-trail.ts). No box, no layout.
    <div className="contents" onClickCapture={opensFromHere}>
      <DetailPanel
        detail={
          artifact ? (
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
        detailWidth={ARTIFACT_PANEL_WIDTH}
        onClose={() =>
          void navigate({
            search: (previous) => ({
              ...previous,
              artifact: undefined,
              artifactVersion: undefined,
            }),
          })
        }
        open={artifact !== undefined}
        title={
          artifact ? <ArtifactPanelTitle artifactId={artifact} /> : undefined
        }
      >
        <GroupBody
          channelId={channelId}
          name={channel.data?.name}
          agentIds={channel.data?.agentIds ?? []}
          notHere={notHere}
        />
      </DetailPanel>
    </div>
  );
}

function GroupBody({
  channelId,
  name,
  agentIds,
  notHere,
}: {
  channelId: string;
  name: string | undefined;
  agentIds: string[];
  notHere: ConversationNotHere | undefined;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        className="sticky top-0 flex min-h-12 flex-row items-center gap-1.5 border-b border-border px-3 py-2"
        data-slot="conversation-header"
      >
        <SidebarToggle />
        <ShellBackButton />
        <ChannelAvatar participantIds={agentIds} size={22} />
        <span className="min-w-0 truncate text-sm tracking-tight">
          {name ?? "Group"}
        </span>
        <GroupPeopleButton channelId={channelId} />
      </div>
      {agentIds.map((agentId) => (
        <BotPausedBanner agentId={agentId} key={agentId} />
      ))}
      {notHere === "looking" ? null : notHere === "gone" ? (
        <ConversationGone />
      ) : (
        // Remounted per channel so one group's transcript never flashes in another.
        <GroupChat channelId={channelId} key={channelId} />
      )}
    </div>
  );
}
