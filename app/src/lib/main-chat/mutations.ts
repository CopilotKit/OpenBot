import { useNavigate } from "@tanstack/react-router";

/*
 * STAND-IN until the main chat lands: the same `useOpenMainChat` its own module exports, so every
 * place the new design opens a Bot already calls it. Here it opens the Bot's chat page; the real
 * one opens the person's main chat with the Bot on the conversation screen. Replaced whole, not
 * merged, when that module arrives.
 */
export function useOpenMainChat() {
  const navigate = useNavigate();
  return {
    open: async (botId: string) => {
      await navigate({ to: "/bot", search: { agent: botId } });
    },
    pending: false,
    error: null as Error | null,
  };
}
