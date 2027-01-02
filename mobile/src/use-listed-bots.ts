import { useMemo } from "react";
import {
  coordinatorBotIds,
  coordinatorConversationId,
  fromName,
  listedBots,
  type ShownName,
  shownName,
  showsBot,
  showsConversation,
} from "./coordinator";
import { queries } from "./queries";
import { useLoad } from "./use-load";

/**
 * What getChiefOfStaff answered, read only in the new design: undefined until it has (or failed), so no list draws the
 * coordinator for a moment and then takes it away. If it fails, nothing more is hidden.
 */
function useCoordinator(redesign: boolean, signedIn: boolean) {
  const chief = useLoad(queries.chiefOfStaff(), signedIn && redesign);
  const settled = !redesign || chief.data !== undefined || Boolean(chief.error);
  return { settled, state: chief.data?.chiefOfStaff ?? null };
}

/**
 * The Bots a list of the person's Bots draws ({@link listedBots}), with the coordinator's Bot left out in the new design
 * (`redesign`). Undefined until the Bots are read and, in the new design, until getChiefOfStaff answers, so the
 * coordinator never shows for a moment and then goes. If getChiefOfStaff fails, nothing more is hidden: the list still
 * draws.
 */
export function useListedBots<
  T extends { id: string; hidden?: boolean | null },
>(
  bots: readonly T[] | undefined,
  redesign: boolean,
  signedIn: boolean,
): T[] | undefined {
  const { settled, state } = useCoordinator(redesign, signedIn);
  return useMemo(
    () =>
      bots && settled
        ? listedBots(bots, redesign, coordinatorBotIds(state))
        : undefined,
    [bots, settled, redesign, state],
  );
}

/**
 * Whether a list of the person's Bots shows a Bot ({@link showsBot}): never the coordinator's in the new design.
 * Undefined until getChiefOfStaff answers, as {@link useListedBots} is.
 */
export function useShowsBot(
  redesign: boolean,
  signedIn: boolean,
): ((botId: string) => boolean) | undefined {
  const { settled, state } = useCoordinator(redesign, signedIn);
  return useMemo(() => {
    if (!settled) return undefined;
    const bots = coordinatorBotIds(state);
    return (botId: string) => showsBot(botId, redesign, bots);
  }, [settled, state, redesign]);
}

/** A conversation as the phone's lists hold it: the API's summary, with its Bots and whether people share it. */
export type ListedConversation = {
  id: string;
  botIds?: readonly string[] | null;
  shared?: boolean | null;
};

/**
 * The one rule for the phone's lists of conversations (subthreads, search, archived, Move to…): whether a list shows a
 * conversation, never the coordinator's in the new design (shared/coordinator.ts), and who a row is from ("Checks across
 * Bots" for what the coordinator's Bot found). `shows` is undefined until the coordinator's state is in.
 */
export function useListedConversation(
  redesign: boolean,
  signedIn: boolean,
): {
  shows: ((conversation: ListedConversation) => boolean) | undefined;
  from: (botId: string, name: string) => string;
  /**
   * THE ONE WAY A SCREEN NAMES A BOT IT HOLDS ({@link shownName}): the Bot's own name, or "Checks across Bots" and
   * `checks` for the coordinator's Bot in the new design. The driver bar, Back and Hand back read it.
   */
  shown: (botId: string, name: string) => ShownName;
  /** Whether the coordinator's state is in: a screen names no Bot before it, so no name flashes and then changes. */
  settled: boolean;
} {
  const { settled, state } = useCoordinator(redesign, signedIn);
  return useMemo(() => {
    const bots = coordinatorBotIds(state);
    const id = coordinatorConversationId(state);
    return {
      settled,
      shows: settled
        ? (conversation: ListedConversation) =>
            showsConversation(
              {
                id: conversation.id,
                botIds: conversation.botIds,
                people: conversation.shared === true,
              },
              redesign,
              bots,
              id,
            )
        : undefined,
      from: (botId: string, name: string) =>
        fromName(botId, name, redesign, bots),
      shown: (botId: string, name: string) =>
        shownName(botId, name, redesign, bots),
    };
  }, [settled, state, redesign]);
}
