import { skipToken, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ComponentProps, MouseEvent } from "react";
import { isPlainClick } from "@/lib/link-clicks";
import { mainChatKeys } from "@/lib/main-chat/queries";

/**
 * The conversation id of the person's main chat with a Bot, once this tab has opened it
 * (`openMainChatNow` keeps it); undefined until then. Read from what the tab holds, never asked for:
 * opening a main chat the first time starts it, which only a press may do.
 */
function useKnownMainChat(botId: string): string | undefined {
  return useQuery<string>({
    queryKey: mainChatKeys.main(botId),
    queryFn: skipToken,
  }).data;
}

/**
 * A BOT'S ROW IS A LINK TO ITS CHAT, as every row that opens a page is: Cmd/Ctrl-click, a middle
 * click and the browser's own "Open link in new tab" and "Copy link" work as on any link, as the
 * Bots' rows did before the new design.
 *
 * A plain press opens the person's main chat with the Bot the way it always has (`onOpen`: started
 * the first time, the same one from every app and device). The link's address is that chat once
 * this tab knows it, and otherwise the Bot's own address (`/bots/<id>`), which opens the same main
 * chat, with the Bot's settings beside it, wherever it is opened.
 */
export function BotChatLink({
  botId,
  onOpen,
  onClick,
  ...props
}: {
  botId: string;
  /** Open the Bot's main chat here: what a plain press does. */
  onOpen: () => void;
} & Omit<ComponentProps<"a">, "href">) {
  const mainId = useKnownMainChat(botId);
  const press = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    // A modified press (a new tab, a new window) is the browser's, at the link's address.
    if (!isPlainClick(event)) return;
    event.preventDefault();
    onOpen();
  };
  // Not read ahead on hover: the press itself opens the chat. A Bot moves by dragging it, which a
  // link's own drag would take over.
  return mainId ? (
    <Link
      draggable={false}
      {...props}
      onClick={press}
      params={{ channelId: mainId }}
      preload={false}
      to="/channel/$channelId"
    />
  ) : (
    <Link
      draggable={false}
      {...props}
      onClick={press}
      params={{ agentId: botId }}
      preload={false}
      to="/bots/$agentId"
    />
  );
}
