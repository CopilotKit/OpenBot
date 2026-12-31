import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { createContext, type ReactNode, useContext } from "react";
import { duplicateAgentMutationOptions } from "@/lib/agents/mutations";
import { queryClient } from "@/query-client";

/*
 * DUPLICATE BOT, from Bot settings' Setup: opens New Bot with the Bot to copy (its private copy,
 * without chats, keys or app access). The dialog is the maker's (`new-bot-sheet.tsx`); whoever draws
 * it gives the way to open it here, so Bot settings never imports the dialog itself.
 *
 * Until a maker is given, Duplicate makes the copy at once, the way today's Bot page does
 * (duplicateBot), and opens it.
 */

/** Open New Bot as a copy of the Bot `botId`. */
export type OpenDuplicate = (botId: string) => void;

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
 * How Duplicate Bot opens the copy: the maker given above, or today's duplicate (`pending` and
 * `error` are that write's; a maker says its own).
 */
export function useDuplicateBot(): {
  open: OpenDuplicate;
  pending: boolean;
  error: Error | null;
} {
  const maker = useContext(DuplicateBotContext);
  const navigate = useNavigate();
  const duplicate = useMutation(duplicateAgentMutationOptions(queryClient));
  if (maker) return { open: maker, pending: false, error: null };
  return {
    open: (botId) =>
      duplicate.mutate(botId, {
        onSuccess: (copy) =>
          void navigate({ to: "/bots/$agentId", params: { agentId: copy.id } }),
      }),
    pending: duplicate.isPending,
    error: duplicate.error,
  };
}
