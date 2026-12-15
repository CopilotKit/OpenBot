import type { Message } from "@ag-ui/core";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  ConversationIntro,
  ConversationIntroPlaceholder,
} from "@/components/channels/conversation-intro";
import { ConversationView } from "@/components/channels/conversation-view";
import { seedMessage } from "@/components/channels/transcript-messages";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { agentListQueryOptions, agentQueryOptions } from "@/lib/agents/queries";
import { useBotSharingAhead } from "@/lib/agents/sharing";
import {
  onPendingStartBot,
  pendingStartBot,
  readPendingStart,
  startDraftKey,
  startedChannelFor,
} from "@/lib/channels/pending-start";
import { useAttachmentLimits } from "@/lib/deployment/queries";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authed/_app/start/$startId")({
  staticData: { arrival: "conversation" },
  component: RouteComponent,
});

/**
 * The conversation a message from home is starting, before it exists.
 *
 * Drawn with the conversation screen's own parts, not a copy of them: its header, and the same
 * `ConversationView` the real one renders, holding the message as its first turn, busy, so the
 * "Thinking" line, the notification offer and the composer are the real ones in the real places,
 * with the Bot's intro above the message (or its room, empty, while a Bot is still being picked). A
 * hand-drawn copy put the message 48px higher than the conversation lands it, without the intro
 * above it or the scrollbar's gutter beside it, so the message jumped down and sideways the moment
 * the conversation replaced it. The transcript is read-only. The composer is not: the person can
 * keep typing while the Bot is picked, as ChatGPT lets them while its answer comes, and what they
 * type is handed on to the conversation's box (`handDraftOn`). It used to be disabled, and anything
 * typed in that second was lost.
 */
function RouteComponent() {
  const { startId } = Route.useParams();
  const attachmentLimits = useAttachmentLimits();
  // Read once: the start forgets itself when it is done, a beat before this screen is replaced, and
  // that must not redirect home in between. The message is made once too, so it keeps its identity.
  const [pending] = useState(() => readPendingStart(startId));
  const [seed] = useState(() =>
    pending ? seedMessage(pending.text, `pending-${startId}`) : null,
  );
  /*
   * The Bot an `@` named, from the roster the home page already loaded, so its name, avatar and
   * intro are on the first frame rather than after a request. A Bot the roster hides (reached by
   * name, not listed) is fetched on its own. With nobody named, the Bot OpenBot picks, the moment
   * it is picked (`notePendingStartBot`), while the conversation is still being made.
   */
  const picked = useSyncExternalStore(onPendingStartBot, () =>
    pendingStartBot(startId),
  );
  const agentId = pending?.agentId ?? picked;
  const roster = useQuery(agentListQueryOptions());
  const listed = agentId
    ? roster.data?.find((agent) => agent.id === agentId)
    : undefined;
  const fetched = useQuery({
    ...agentQueryOptions(agentId ?? ""),
    enabled: Boolean(agentId) && roster.data !== undefined && !listed,
  });
  const bot = listed ?? fetched.data;
  useBotSharingAhead();
  /*
   * A Bot that comes in after the first frame fades in where it goes, so it reads as filled in, not
   * as something that popped. One named with `@` is on the first frame and simply there.
   */
  const [namedAtSend] = useState(() => pending?.agentId != null);
  const arrives = namedAtSend
    ? undefined
    : "animate-in fade-in-0 duration-150 motion-reduce:animate-none";
  /*
   * The message goes in one commit after the intro, not with it. The conversation that replaces
   * this lands its first message the same way: its seed is swapped for the thread's own copy, a new
   * row, which the scroller takes for a message just sent. Arriving the same way here, it is placed
   * by the same rule: under the whole intro while the conversation fits in the view (see
   * `holdTheRoom` in `ui/message-scroller.tsx`), so nothing moves when the conversation replaces
   * this. A layout effect, so both commits land before the first paint.
   */
  const [shown, setShown] = useState<readonly Message[]>([]);
  useLayoutEffect(() => {
    if (seed) setShown([seed]);
  }, [seed]);

  // Back to a placeholder whose conversation now exists: that conversation is what they came for.
  const [started] = useState(() => startedChannelFor(startId));
  if (started)
    return (
      <Navigate
        params={{ channelId: started }}
        replace
        to="/channel/$channelId"
      />
    );
  // A reload, or a link: nothing is being started under this id, so there is nothing to show.
  if (!pending || !seed) return <Navigate replace to="/" />;

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div
        className="min-h-12 border-b border-border sticky top-0 flex flex-row flex-wrap items-center justify-between px-3 py-2 gap-2"
        data-slot="conversation-header"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <SidebarToggle />
          {/*
           * NOTHING HERE UNTIL THE BOT IS KNOWN. "Picking a Bot" stood here, over a pulsing outline of
           * a Bot, while the message and "Thinking" under it already said the Bot was on it: a loading
           * bar at the top of a conversation that had started, and what a dogfooder named as making
           * a task feel slow to get going. ChatGPT, Claude and Gemini show the message and their
           * working state in the thread on Send, and no loading bar. The Bot comes in here, in its
           * place in the header, once it is known: an `@` named it, or OpenBot has picked it.
           */}
          {agentId ? (
            <span
              className={cn("flex min-w-0 items-center gap-1.5", arrives)}
              key={agentId}
            >
              <ChannelAvatar participantIds={[agentId]} size={22} />
              <span className="min-w-0 text-sm tracking-tight truncate">
                {bot?.name ?? ""}
              </span>
            </span>
          ) : null}
        </div>
      </div>
      <ConversationView
        busy
        /*
         * The box is live, as a conversation's box is while its Bot works: what is typed, pasted or
         * attached here is kept under the start's own name and goes on to the conversation's box
         * once it is made (`useStartChannel`), with the caret. A turn is in flight, so nothing is
         * sent from here; the person sends it, or queues it, from the conversation.
         */
        pending
        starting
        draftKey={startDraftKey(startId)}
        holdsFilesUntilSent
        attachmentLimits={attachmentLimits}
        intro={
          /*
           * The Bot's own intro once it is known, and until then its room, kept empty: the
           * conversation that replaces this has an intro above the message either way, so the
           * message is placed under it from the first frame and nothing moves when the Bot comes
           * in. The room used to hold a pulsing outline of a Bot (see the header above).
           */
          bot ? (
            <div className={arrives}>
              <ConversationIntro agent={bot} />
            </div>
          ) : (
            <ConversationIntroPlaceholder />
          )
        }
        messages={shown}
        onSubmit={() => undefined}
      />
    </div>
  );
}
