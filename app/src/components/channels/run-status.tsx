import {
  type AbstractAgent,
  CopilotChatMessageView,
} from "@copilotkit/react-core/v2";
import { useQuery } from "@tanstack/react-query";
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
} from "react";
import { IconArrowsExchange } from "@/components/icons";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
} from "@/components/ui/item";
import {
  type ModelFallback,
  modelFallbackLine,
  useModelFallbacks,
} from "@/lib/copilot/model-fallback";
import {
  type PartsNotLoaded,
  usePartsNotLoaded,
} from "@/lib/copilot/parts-not-loaded";
import {
  type Retrying,
  retryingAnnouncement,
  useReconnecting,
  useRetryingLine,
} from "@/lib/copilot/reconnecting";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import { PartsNotLoadedNotice } from "./parts-not-loaded-notice";

/**
 * WHAT A RUN SAYS ABOUT ITSELF WHILE IT GOES, ON EVERY SCREEN THAT SHOWS A RUN.
 *
 * Two things a run says that are about the run, not the answer: the Bot is waiting to ask its model
 * again ("Retrying in 8s · attempt 2/10", `lib/copilot/reconnecting.ts`), and the rest of the turn
 * went on another model ("Claude Opus 5.5 is in high demand right now, so Claude Sonnet 5.5 answered
 * instead.", `lib/copilot/model-fallback.ts`). Claude Code says both in its own transcript
 * (code.claude.com/docs/en/errors, "Retrying in Ns · attempt x/y"; code.claude.com/docs/en/model-config,
 * "switched to X due to high demand"). And a third: the run went on without part of the Bot that
 * didn't load (`lib/copilot/parts-not-loaded.ts`), said in the same place as a move.
 *
 * FOUND IN THE LIVE OVERLOAD CHECK (15 Dec). The conversation screen drew both, and the Bot's own
 * page (/bot, the packaged chat) drew neither: the same run on the same Bot, its countdown and its
 * note heard by the browser, and the page showed only the answer, or nothing until the tries ran
 * out. Each screen had wired the two by hand, and the page that came later never was.
 *
 * So both live here, once: what is listened for (`useRunStatus`), and what is drawn (`RunStatusLine`,
 * `ModelFallbackNotice`). The conversation's transcript draws them in its own rows; the packaged chat
 * draws them through its slots, `cursor` and `assistantMessage` (`RunStatusProvider`,
 * `RunStatusCursor`, `WithFallbackNotice`). A screen that shows a run uses these, not a copy.
 */

/**
 * What one agent's run says about itself now: a wait in progress, every move it made, and the parts
 * of the Bot that didn't load (`lib/copilot/parts-not-loaded.ts`).
 */
export type RunStatus = {
  reconnecting: Retrying | null;
  /** Each move, by the ids of what the Bot said after it (`watchModelFallbacks`). */
  fallbacks: ReadonlyMap<string, ModelFallback>;
  /** Each note of parts that didn't load, by the ids of what the Bot said after it. */
  partsNotLoaded: ReadonlyMap<string, PartsNotLoaded>;
};

/**
 * Listens to `agent`'s runs for all three. Subscribe before the conversation joins its thread, so a
 * reload's replay draws a move or a note again. `onMoved`: see `useModelFallbacks`.
 */
export function useRunStatus(
  agent: Pick<AbstractAgent, "subscribe">,
  onMoved?: (fallback: ModelFallback) => void,
): RunStatus {
  const reconnecting = useReconnecting(agent);
  const fallbacks = useModelFallbacks(agent, onMoved);
  const partsNotLoaded = usePartsNotLoaded(agent);
  return { reconnecting, fallbacks, partsNotLoaded };
}

/**
 * The Bot has the turn and has produced nothing yet: "Thinking", or while it waits to ask its model
 * again, the countdown.
 *
 * THE GAP THIS FILLS IS THE WORST ONE IN THE CONVERSATION. Between pressing send and the first token
 * there was `aria-busy` and nothing else: announced to a screen reader, invisible to everybody else.
 * A person who has just asked something watches their own message sit there, and a Bot that is
 * thinking is indistinguishable from a Bot that failed silently — which this app has shipped before.
 *
 * It borrows the shimmer a running tool line uses, so "working on it" reads the same whether the
 * work is a tool call or a model that has not spoken yet.
 *
 * While the Bot waits to ask its model again, the same line counts the wait down, "Retrying in 8s ·
 * attempt 2/10" (`retryingLine`). Same line and same shimmer: the Bot is still on it, and the person
 * sees how long until it tries. Only if the tries run out does the turn's notice say so.
 */
export function RunStatusLine({
  saying = "Thinking",
  announced,
}: {
  saying?: string;
  /**
   * What a screen reader is told instead of `saying`, where `saying` ticks: a retry's countdown is
   * told once per attempt (`retryingAnnouncement`), not every second.
   */
  announced?: string;
}) {
  return (
    <p
      // Even figures, so the countdown's seconds don't shift the words after them as they change.
      className="tool-line-running text-muted-foreground text-sm tabular-nums"
      // `status` rather than `alert`: this is progress, not something that interrupts what somebody
      // is doing. The text says it, so a screen reader is told the same thing the shimmer implies.
      role="status"
    >
      {announced === undefined ? (
        saying
      ) : (
        <>
          <span aria-hidden="true">{saying}</span>
          <span className="sr-only">{announced}</span>
        </>
      )}
    </p>
  );
}

/**
 * OpenBot's note above an answer the Bot gave on another model (`lib/copilot/model-fallback.ts`):
 * the model it runs on declined the turn ("Claude Opus 5.5 couldn't answer this, so Claude Opus 4.8
 * answered instead."), was at capacity ("… is in high demand right now, so …"), or was retired by
 * its provider. Claude Code shows the same notice in its transcript when it switches a request to a
 * fallback model (https://code.claude.com/docs/en/model-config#automatic-model-fallback).
 *
 * The app's notice, as `RunGuardNotice` draws it: one outlined row, its icon in the media tile, the
 * sentence in the foreground. Muted ink, not a warning: nothing failed, and the answer is below it.
 *
 * Both models are named as the model picker names them, from the same catalogue (already read for
 * the picker, so no new request), and by the catalogue's own rule for a model it no longer offers.
 */
export function ModelFallbackNotice({ fallback }: { fallback: ModelFallback }) {
  const { data: catalogue } = useQuery(modelCatalogueQueryOptions());
  return (
    <Item
      aria-label="Note from OpenBot"
      className="w-full bg-card"
      data-row="model-fallback"
      data-testid="model-fallback-notice"
      role="note"
      size="sm"
      variant="outline"
    >
      <ItemMedia variant="icon">
        <IconArrowsExchange className="text-muted-foreground" />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemDescription className="line-clamp-none text-foreground text-sm">
          {modelFallbackLine(fallback, catalogue)}
        </ItemDescription>
      </ItemContent>
    </Item>
  );
}

const NO_STATUS: RunStatus = {
  reconnecting: null,
  fallbacks: new Map(),
  partsNotLoaded: new Map(),
};
const RunStatusContext = createContext<RunStatus>(NO_STATUS);

/**
 * For a screen whose transcript is the packaged chat's: listens to `agent` (`useRunStatus`) and hands
 * what it hears to the chat's slots below it, `RunStatusCursor` and `WithFallbackNotice`.
 */
export function RunStatusProvider({
  agent,
  children,
}: {
  agent: Pick<AbstractAgent, "subscribe">;
  children: ReactNode;
}) {
  const status = useRunStatus(agent);
  return (
    <RunStatusContext.Provider value={status}>
      {children}
    </RunStatusContext.Provider>
  );
}

/**
 * The packaged chat's `cursor` slot, which it draws while a run has said nothing yet: its own cursor,
 * or while the Bot waits to ask its model again, the countdown line the conversation draws.
 */
export function RunStatusCursor(
  props: ComponentProps<typeof CopilotChatMessageView.Cursor>,
) {
  const { reconnecting } = useContext(RunStatusContext);
  const saying = useRetryingLine(reconnecting);
  if (saying === null || !reconnecting)
    return <CopilotChatMessageView.Cursor {...props} />;
  return (
    <RunStatusLine
      announced={retryingAnnouncement(reconnecting)}
      saying={saying}
    />
  );
}

/**
 * For the packaged chat's `assistantMessage` slot: the message as the slot draws it, with the notes
 * said before it above it (parts that didn't load, then a move), as the conversation's transcript
 * places them. Just the message when nothing was said before it.
 */
export function WithFallbackNotice({
  messageId,
  children,
}: {
  messageId: string;
  children: ReactNode;
}) {
  const status = useContext(RunStatusContext);
  const fallback = status.fallbacks.get(messageId);
  const parts = status.partsNotLoaded.get(messageId);
  if (!fallback && !parts) return children;
  return (
    <div className="flex w-full flex-col gap-3">
      {parts ? <PartsNotLoadedNotice parts={parts} /> : null}
      {fallback ? <ModelFallbackNotice fallback={fallback} /> : null}
      {children}
    </div>
  );
}
