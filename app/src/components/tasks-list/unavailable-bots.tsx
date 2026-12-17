import { useId } from "react";
import { IconLock, IconTrash } from "@/components/icons";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { LostBotItems } from "@/lib/api/generated/model";
import { cn } from "@/lib/utils";

/**
 * The Bots whose items are off the person's list because they can no longer use them: one line each,
 * saying which Bot, how many of its items are off the list, why, and who to ask. The server leaves
 * the items out and names the Bots (`unavailable`); shared again, the items come back by themselves.
 *
 * As the leaders do when access goes: Gemini takes a Gem off the person's Drive, Claude's project
 * leaves their list, and Microsoft Copilot Studio says to contact the owner. Nothing here is thrown at
 * the person on a press: the list says it once, in place.
 *
 * Each line is named by its title (`aria-labelledby`), so a screen reader names it by its Bot.
 */
export function UnavailableBots({
  bots,
  className,
}: {
  bots: readonly LostBotItems[];
  className?: string;
}) {
  const baseId = useId();
  if (bots.length === 0) return null;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {bots.map((bot) => {
        const deleted = bot.reason === "deleted";
        const Icon = deleted ? IconTrash : IconLock;
        const title =
          bot.items === 1
            ? `1 item from ${bot.botName} is off your list`
            : `${bot.items} items from ${bot.botName} are off your list`;
        const titleId = `${baseId}-${bot.botId}`;
        return (
          <Alert
            aria-labelledby={titleId}
            data-reason={bot.reason}
            data-slot="unavailable-bot"
            key={bot.botId}
            role="status"
            variant="warning"
          >
            <Icon />
            <AlertTitle id={titleId}>{title}</AlertTitle>
            <AlertDescription>{bot.sentence}</AlertDescription>
          </Alert>
        );
      })}
    </div>
  );
}
