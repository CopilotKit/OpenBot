import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { buttonVariants } from "@/components/ui/button";
import { botKeyLink } from "@/lib/agents/key-link";
import { agentQueryOptions } from "@/lib/agents/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * Under a turn the Bot's own agent refused (it answered 401 or 403, and the server ended the run
 * with a RUN_ERROR coded `BOT_KEY_REFUSED`): the way to the Bot's key, for whoever manages the Bot.
 * Anybody else reads the sentence above it and nothing more, since only the Bot's owner can fix it.
 *
 * Drawn as the stopped connection's ways on are (`StoppedConnectionNotice`): an outlined small
 * button under the stopped turn. A link in the app, so it opens the Bot's Setup with the Key dialog
 * open (lib/agents/key-link.ts). The Bot is read again for its own `canManage`, decided by the
 * server. Named query client, as everything drawn inside a conversation.
 *
 * Any Bot at an address of its own gets it, whatever runs it: the code is the server's, about the
 * address, not about one kind of agent.
 */
export function BotKeyRefusedNotice({ botId }: { botId: string }) {
  const bot = useQuery(agentQueryOptions(botId), queryClient).data;
  if (!bot?.canManage) return null;
  return (
    <div className="flex flex-wrap gap-2">
      <Link
        className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
        {...botKeyLink(bot.id)}
      >
        {bot.hasAuth ? "Replace the key" : "Add a key"}
      </Link>
    </div>
  );
}
