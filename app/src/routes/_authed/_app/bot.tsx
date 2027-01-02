import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { ConversationApprovals } from "@/components/approvals/inline-approval";
import { BotChatTranscript } from "@/components/channels/bot-chat-transcript";
import { ComputerChatControls } from "@/components/computer/computer-controls";
import { ComputerViewPanel } from "@/components/computer/computer-panel";
import { useCardsFirst } from "@/components/computer/use-cards-first";
import { IconPlus } from "@/components/icons";
import {
  DetailPanel,
  detailFitsBeside,
} from "@/components/layout/detail-panel";
import { SidebarToggleBar } from "@/components/layout/sidebar-toggle";
import { AddModelKeyLink } from "@/components/channels/add-model-key-link";
import { AddCardButton } from "@/components/plan/add-card-button";
import { StarPrompt } from "@/components/star-prompt/star-prompt";
import { Button } from "@/components/ui/button";
import { statusFill } from "@/components/ui/status-tint";
import { defaultAgentId } from "@/lib/agents/default-agent";
import {
  type AgentProfile,
  agentKeys,
  agentListQueryOptions,
} from "@/lib/agents/queries";
import { getBot } from "@/lib/api/generated/bots/bots";
import { organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { useOpenComputerOnRequest } from "@/lib/computers/panel-view";
import { useActiveBot } from "@/lib/copilot/active-bot";
import { useBotActivity } from "@/lib/copilot/bot-activity";
import { useBotAgentReady } from "@/lib/copilot/bot-agent";
import { useBotThread } from "@/lib/copilot/bot-thread";
import {
  failedTurnWords,
  invitesSendingAgain,
} from "@/lib/copilot/failed-turn-words";
import { LiveThreadUpdates } from "@/lib/copilot/live-thread-updates";
import { endingSaying, useStoppedTurn } from "@/lib/copilot/stopped-turn";
import { useNoBotComputers } from "@/lib/deployment/queries";
import { failureSaid, isHeld, loadFailure } from "@/lib/load-failure";
import { searchTextEntry } from "@/lib/search-text";

export const Route = createFileRoute("/_authed/_app/bot")({
  component: RouteComponent,
  /*
   * `?agent=` is read as text whatever the router parsed it into (`searchText`), because search
   * values are JSON-parsed and a Bot id made of digits would otherwise arrive as a number and open
   * this deployment's default Bot rather than the named one. `?watch=` is a flag and is read as the
   * boolean it is parsed into: anything else is not the flag being set.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): { agent?: string; watch?: boolean } => ({
    ...searchTextEntry("agent", search.agent),
    ...(search.watch === true ? { watch: true } : {}),
  }),
});

/**
 * Which Bot this screen is for.
 *
 * WHATEVER THIS DEPLOYMENT ACTUALLY HAS. The default used to be a hardcoded `risk-analyst`, a name
 * from a tenant package this one is not: on a clone that ships anything else, opening this screen
 * without naming a Bot took the whole page down to an unstyled error boundary, because the chat
 * throws when asked for an agent the runtime never synced. OpenBot exists to be forked, so a Bot
 * name written into a route is a defect on every fork but the one it came from.
 *
 * A named Bot that this deployment does not have is answered in a sentence rather than thrown,
 * for the same reason: a mistyped link is not a crash.
 */
type BotDetailLookup =
  | { bot: AgentProfile; status: "found" }
  | { status: "missing" };

/** One Bot, read through the API (`getBot`): found, or not here at all (404). */
async function loadExplicitBot(agentId: string): Promise<BotDetailLookup> {
  try {
    const { bot } = await getBot(organizationId(), agentId, {
      fallback: "Couldn't load this Bot.",
    });
    return { bot, status: "found" };
  } catch (error) {
    if (error instanceof ClientError && error.status === 404)
      return { status: "missing" };
    throw error;
  }
}

function RouteComponent() {
  const search = Route.useSearch();
  const agent = search.agent === "" ? undefined : search.agent;
  const {
    data: agents,
    error,
    isError,
    isPending,
  } = useQuery(agentListQueryOptions());
  const agentId = agent ?? defaultAgentId(agents);
  const listedBot = agents?.find((candidate) => candidate.id === agentId);
  const detailAgentId = agent ?? "";
  const shouldLoadExplicitBot =
    Boolean(agent) && agents !== undefined && listedBot === undefined;
  const {
    data: detail,
    error: detailError,
    isError: isDetailError,
    isPending: isDetailPending,
  } = useQuery({
    enabled: shouldLoadExplicitBot,
    queryKey: agentKeys.botRouteDetail(detailAgentId),
    queryFn: () => loadExplicitBot(detailAgentId),
    retry: false,
  });
  const bot =
    listedBot ?? (detail?.status === "found" ? detail.bot : undefined);
  const known = bot !== undefined;

  if (isPending || (shouldLoadExplicitBot && isDetailPending)) return null;
  if (isError && agents === undefined) {
    return (
      <div className="flex h-screen items-center justify-center p-6">
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            error,
            "Couldn't load your Bots. Try again in a moment.",
          )}
        </p>
      </div>
    );
  }
  if (shouldLoadExplicitBot && isDetailError) {
    return (
      <div className="flex h-screen items-center justify-center p-6">
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(
            detailError,
            "Couldn't load this Bot. Try again in a moment.",
          )}
        </p>
      </div>
    );
  }
  if (!agentId || !known) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 p-6">
        <p className="text-balance text-center text-muted-foreground text-sm">
          {/*
           * Not the id from the link: it means nothing to the person, who most often followed a
           * link to a Bot that has since been deleted or is no longer shared with them.
           */}
          {agent
            ? "This Bot isn't available to you. It may have been deleted, or it isn't shared with you."
            : "There are no Bots yet."}
        </p>
        {agent ? (
          <Button render={<Link to="/bots" />} size="sm" variant="outline">
            Open Bots
          </Button>
        ) : null}
      </div>
    );
  }

  /*
   * Keyed on the Bot, so the hooks below never see it change under them. They cannot be called
   * conditionally, and the guards above return before any of them run.
   */
  return <BotChat agentId={agentId} key={agentId} name={bot.name} />;
}

/**
 * The Bot's conversation, once the chat runtime can be asked for it. A Bot the runtime's list did
 * not have when the app opened (one made or shared since) is added to it first (`useBotAgentReady`):
 * the conversation's hooks bind to it by id, and binding to an id the list lacks threw, taking the
 * page down to the error screen.
 */
function BotChat({ agentId, name }: { agentId: string; name: string }) {
  const ready = useBotAgentReady(agentId);
  return ready ? <BotConversation agentId={agentId} name={name} /> : null;
}

function BotConversation({ agentId, name }: { agentId: string; name: string }) {
  // Tool calls here act on this Bot's own computer.
  useActiveBot(agentId);
  /*
   * Minted by this deployment rather than by the chat, and only as the first message of a
   * conversation goes (`ensureThread`): opening this page makes nothing. `history` reports whether
   * Intelligence still recognised the thread this browser remembered from a previous visit, so the
   * page can say so instead of letting the Bot answer as if nothing were missing. `startNew` opens
   * a new, empty conversation for the New conversation control below.
   */
  const {
    resolved,
    threadId,
    conversation,
    liveThreadId,
    history,
    historyError,
    startNew,
    ensureThread,
  } = useBotThread(agentId);
  const historyHeld = isHeld(historyError);
  /*
   * A turn that ends without an answer has to be said out loud here, because the packaged chat says
   * nothing. It reports a failed run to an `onError` prop and otherwise carries on as though the
   * turn simply finished: the composer unlocks, the spinner goes, and the transcript keeps the
   * person's own message with nothing under it. The banner that would have explained it belongs to
   * a provider this app does not mount.
   */
  const stopped = useStoppedTurn(agentId);
  // What the Bot did on its computer in this conversation, for the Activity pane beside its screen.
  useBotActivity(agentId);
  const { watch } = Route.useSearch();
  const navigate = Route.useNavigate();
  const showComputer = (open: boolean) =>
    navigate({
      search: (previous) => ({ ...previous, watch: open ? true : undefined }),
    });
  // A command in the chat clicked opens the Computer on its terminal.
  useOpenComputerOnRequest(agentId, () => showComputer(true));
  const noComputers = useNoBotComputers() === true;
  // With no room beside the chat the Computer is a sheet over it, which gives way to a waiting card.
  const [computerFits, setComputerFits] = useState(false);
  useCardsFirst({
    botId: agentId,
    threadId,
    covers: !computerFits,
    watching: watch === true,
    close: () => showComputer(false),
    computers: !noComputers,
  });

  return (
    <DetailPanel
      title="Computer"
      open={watch === true}
      onClose={() => showComputer(false)}
      onRoomChange={(room) => setComputerFits(detailFitsBeside(room))}
      waiting={threadId ? <ConversationApprovals threadId={threadId} /> : null}
      detail={<ComputerViewPanel agentId={agentId} name={name} />}
    >
      <div className="flex h-full min-h-0 flex-col">
        <SidebarToggleBar />
        <header className="border-b px-6 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/*
             * The Bot this screen is actually showing. A name written into the markup is wrong on
             * every deployment whose package did not happen to use it, which is the same defect the
             * route default above was fixed for: this screen called whichever Bot you opened
             * "Browser Bot", including the one named something else two lines of state away.
             */}
            <h1 className="text-lg font-semibold">{name}</h1>
            {/*
             * Labelled rather than the bare icon button the sidebar uses for its own "start
             * something new" control: that one opens an empty screen, but this one throws away
             * whatever conversation is currently on screen, and a click with that consequence
             * deserves a word, not just a glyph.
             */}
            <div className="flex flex-wrap items-start gap-2">
              <ComputerChatControls
                computerId={agentId}
                noComputers={noComputers}
                fitsBeside={computerFits}
                open={watch === true}
                onOpenChange={showComputer}
              />
              <Button onClick={startNew} size="sm" variant="ghost">
                <IconPlus />
                New conversation
              </Button>
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            Ask it to open a page and watch it work.
          </p>
        </header>
        {/*
         * Both banners render as plain siblings in this fixed order, never one nested inside the
         * other, so either can appear alone or both together without the layout jumping around
         * depending on which conditions are true.
         */}
        {history === "unavailable" ? (
          <p
            className={
              historyHeld
                ? "border-b bg-muted/40 px-6 py-2 text-muted-foreground text-sm"
                : `border-b px-6 py-2 text-destructive text-sm ${statusFill.destructive}`
            }
            data-testid="bot-chat-history-unavailable"
            role="alert"
          >
            {loadFailure(
              historyError,
              "Couldn't load earlier messages. The Bot is answering without them.",
            )}
          </p>
        ) : null}
        {/*
         * Under the header rather than at the end of the transcript, which is where the missing answer
         * was going to be and where the channel draws its own version of this. The packaged chat owns
         * that list and virtualises it, so reaching into it means replacing the whole message view and
         * taking on its scrolling. The cost of putting the sentence here instead is that it is not
         * beside the gap it explains; what it buys is that it is always on screen, whatever the
         * transcript has been scrolled to, and that it survives the next release of the chat.
         */}
        {/* OpenBot holding off (a move, a brief outage) is said calmly: nothing failed. */}
        {stopped ? (
          <div
            className={
              isHeld(stopped)
                ? "flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-muted/40 px-6 py-2"
                : `flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-6 py-2 ${statusFill.destructive}`
            }
          >
            <p
              className="text-destructive text-sm"
              data-testid="bot-chat-stopped"
              role="alert"
            >
              {/*
               * Said by the rule every failed turn is said by (`failedTurnWords`): one that did
               * work, or isn't known not to have, says to check; this bar offers no Try again.
               */}
              {failureSaid(
                endingSaying(
                  stopped,
                  failedTurnWords(stopped, {
                    triesAgain: false,
                    invites: invitesSendingAgain(stopped),
                  }),
                ),
              )}
            </p>
            {/* A run refused because the organization needs a card is answered here. */}
            <AddCardButton />
            {/*
             * And the way on the sentence asks for, as a conversation's notice draws it: New
             * conversation, Sign in again, Connect your AI, or an admin's Add a model key.
             */}
            {isHeld(stopped) ? null : (
              <AddModelKeyLink reason={stopped.message} />
            )}
          </div>
        ) : null}
        {/*
         * The ask to star OpenBot on GitHub, when the server says it is due: this is the screen where
         * a Bot's answer can be copied, which is one of the wins it follows (`StarPrompt`). Under the
         * header with the banners, for the same reason as them: the packaged chat owns the space
         * above its message box. Never while this chat shows an error. As wide as the chat's own
         * column, with the conversation's composer column's gutters, so it lines up with the message
         * box under it.
         */}
        {stopped || history === "unavailable" ? null : (
          <div className="mx-auto w-full max-w-[calc(var(--container-3xl)+2rem)] px-4 pt-3 empty:hidden">
            <StarPrompt />
          </div>
        )}
        <div className="min-h-0 flex-1">
          {/*
           * Keyed on the conversation as well as the agent. Switching agents was already handled by
           * `agentId`, but `startNew` changes only the conversation while the agent stays put, and
           * the packaged chat's own `startNewThread`/`setActiveThreadId` are proven no-ops once
           * `threadId` is a controlled prop (node_modules/@copilotkit/react-core/dist/copilotkit-
           * C4RqjAba.mjs:226-254): asking it to start over does nothing while it still holds the
           * old id. A key that omits the conversation would leave the previous one on screen under
           * a composer that silently posts to the new one. Not on the thread: a new conversation's
           * thread is named as its first message goes, and that message is in this chat.
           */}
          {/*
           * A run started elsewhere on this thread is picked up live. Live updates name the thread
           * by its live id, which the chat is helped to hear only where that is not the id it has.
           */}
          {threadId && liveThreadId && liveThreadId !== threadId ? (
            <LiveThreadUpdates
              agentId={agentId}
              key={`${agentId}:${threadId}`}
              liveThreadId={liveThreadId}
              threadId={threadId}
            />
          ) : null}
          {resolved ? (
            <BotChatTranscript
              agentId={agentId}
              key={`${agentId}:${conversation}`}
              onFirstSend={ensureThread}
              threadId={threadId}
            />
          ) : null}
        </div>
      </div>
    </DetailPanel>
  );
}
