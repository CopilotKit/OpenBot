import { useNavigate } from "@tanstack/react-router";
import { useMainChats } from "@/lib/deployment/queries";

/**
 * NEW SUBTHREAD: a draft of a subthread of the Bot's main chat, as the design's New Subthread opens
 * one ("A draft here belongs to the person. Only an explicit send starts work."). Nothing is made on
 * the press: the draft page (`/new-subthread`) makes the subthread on its first send
 * (lib/main-chat/new-subthread.ts), as Claude and ChatGPT make a new chat on its first message, so a
 * draft left untouched leaves no row in any list. Every New Subthread comes here: the Bot's list,
 * the phone's list, and the main chat's options.
 *
 * Where OpenBot keeps no main chats (the switch off, or an older server), or with no Bot named (Home's
 * every-Bot list, where New chat asks which Bot first), it opens New chat as before.
 */
export function useStartSubthread() {
  const mainChats = useMainChats();
  const navigate = useNavigate();
  const start = async (botId: string | null | undefined): Promise<void> => {
    if (!mainChats || !botId) {
      await navigate(
        botId
          ? { to: "/channel/new", search: { agent: botId } }
          : { to: "/channel/new" },
      );
      return;
    }
    await navigate({ to: "/new-subthread", search: { agent: botId } });
  };
  return { start };
}
