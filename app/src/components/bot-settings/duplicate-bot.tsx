import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { createContext, type ReactNode, useContext } from "react";
import { duplicateAgentMutationOptions } from "@/lib/agents/mutations";
import { agentQueryOptions } from "@/lib/agents/queries";
import { openBotMaker } from "@/lib/bot-maker";
import { queryClient } from "@/query-client";

/*
 * DUPLICATE BOT, from Bot settings' Setup: opens New Bot with the Bot to copy (its private copy,
 * without chats, keys or app access). The dialog is the maker's (`bot-maker.tsx`); the frame gives
 * the way to open it here (`openDuplicateInMaker`), so Bot settings never imports the dialog itself.
 *
 * Without one, Duplicate makes the copy at once, the way today's Bot page does (duplicateBot), and
 * opens it.
 */

/** Open New Bot as a copy of the Bot `botId`; a refusal to read the Bot rejects. */
export type OpenDuplicate = (botId: string) => Promise<void>;

/**
 * The new design's way: New Bot (`openBotMaker`) filled in as a copy of the Bot, read through the
 * Bot's own query (from the cache when Bot settings has it). What was focused, the Duplicate Bot
 * row, gets focus back when New Bot closes.
 */
export const openDuplicateInMaker: OpenDuplicate = async (botId) => {
  const opener =
    typeof document === "undefined"
      ? null
      : (document.activeElement as HTMLElement | null);
  const copyFrom = await queryClient.ensureQueryData(agentQueryOptions(botId));
  openBotMaker({ copyFrom, opener });
};

const DuplicateBotContext = createContext<OpenDuplicate | null>(null);

/** Gives Bot settings the way to open New Bot in copy mode. */
export function DuplicateBotProvider({
  open,
  children,
}: {
  open: OpenDuplicate;
  children: ReactNode;
}) {
  return (
    <DuplicateBotContext.Provider value={open}>
      {children}
    </DuplicateBotContext.Provider>
  );
}

/**
 * How Duplicate Bot opens the copy: the maker given above, or today's duplicate. A Bot at an agent's
 * address somebody connected is copied at once, as today's Bot page copies it: New Bot makes Bots
 * that run on OpenBot. `pending` and `error` are whichever ran: reading the Bot for New Bot, or the
 * duplicate itself.
 */
export function useDuplicateBot(): {
  open: (botId: string, options?: { connected?: boolean }) => void;
  pending: boolean;
  error: Error | null;
} {
  const maker = useContext(DuplicateBotContext);
  const navigate = useNavigate();
  const viaMaker = useMutation({
    mutationFn: (botId: string) => (maker ? maker(botId) : Promise.resolve()),
  });
  const duplicate = useMutation(duplicateAgentMutationOptions(queryClient));
  return {
    open: (botId, { connected = false } = {}) =>
      maker && !connected
        ? viaMaker.mutate(botId)
        : duplicate.mutate(botId, {
            onSuccess: (copy) =>
              void navigate({
                to: "/bots/$agentId",
                params: { agentId: copy.id },
              }),
          }),
    pending: viaMaker.isPending || duplicate.isPending,
    error: viaMaker.error ?? duplicate.error,
  };
}
