import { Link } from "@tanstack/react-router";
import { TopBanner } from "@/components/layout/top-banner";
import { Button } from "@/components/ui/button";
import { botKeyLink } from "@/lib/agents/key-link";
import { stillToSetKey, useMovedBotKeys } from "@/lib/moves/bot-keys";

/**
 * A slim bar over every page, beside the apps-to-reconnect bar (`MovedAppsBanner`) and built the
 * same way: the Bots whose key couldn't come across in the person's move to OpenBot Cloud, each a
 * link to its Key setting (lib/agents/key-link.ts). A Bot goes from it once it has a key again, or
 * once it no longer exists; the bar goes with the last one. Nothing on an OpenBot nobody moved to.
 *
 * Without the key such a Bot's agent refuses every message, so the person is told before they find
 * that out in a conversation.
 */
export function MovedBotKeysBanner() {
  const bots = useMovedBotKeys();
  if (bots.length === 0) return null;
  return (
    <TopBanner
      aria-label="Bots that need their key"
      className="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-border bg-muted/60 px-4 py-1.5 text-sm"
    >
      <p className="text-foreground">{stillToSetKey(bots.length)}.</p>
      {bots.map((bot) => (
        <Button
          // Foreground, not the link variant's primary, which is a mid grey on the dark bar.
          className="px-0 text-foreground underline"
          key={bot.id}
          render={<Link {...botKeyLink(bot.id)} />}
          size="sm"
          variant="link"
        >
          {bot.name}
        </Button>
      ))}
    </TopBanner>
  );
}
