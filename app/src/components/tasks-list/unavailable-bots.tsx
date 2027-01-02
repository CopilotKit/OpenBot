import { offYourList } from "@openbot/shared/inbox-words";
import { IconLock, IconTrash } from "@/components/icons";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { LostBotItems } from "@/lib/api/generated/model";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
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
 * Each line is named by its title (the Alert primitive), so a screen reader names it by its Bot.
 */
export function UnavailableBots({
  bots,
  className,
}: {
  bots: readonly LostBotItems[];
  className?: string;
}) {
  // Each Bot named by the one rule: the coordinator's is the checks across Bots in the new design.
  const listed = useListedBot();
  if (bots.length === 0) return null;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {bots.map((bot) => {
        const deleted = bot.reason === "deleted";
        const Icon = deleted ? IconTrash : IconLock;
        const title = offYourList(
          bot.items,
          listed.from(bot.botId, bot.botName),
        );
        return (
          <Alert
            data-reason={bot.reason}
            data-slot="unavailable-bot"
            key={bot.botId}
            role="status"
            variant="warning"
          >
            <Icon />
            <AlertTitle>{title}</AlertTitle>
            <AlertDescription>{bot.sentence}</AlertDescription>
          </Alert>
        );
      })}
    </div>
  );
}
