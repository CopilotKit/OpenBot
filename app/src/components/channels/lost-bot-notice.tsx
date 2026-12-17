import { useId } from "react";
import { IconLock, IconTrash } from "@/components/icons";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { LostBot } from "@/lib/api/generated/model";

/**
 * A conversation whose Bot the person can no longer use, said in the conversation in place of the
 * box to write in: which Bot, why (its share was taken, or it was deleted) and who to ask, with what
 * they already said still there to read.
 *
 * Driven by the server's `unavailableBot` on the conversation, never by a refusal's words, so the
 * same notice is drawn after a reload as when a message was just refused. A reason this app doesn't
 * know yet (the list grows) draws as a lost share. As the leaders do when access goes: Microsoft
 * Copilot Studio's "You don't have access to talk to this bot, contact the owner"; Claude and
 * Gemini take the project or Gem off the person's lists and leave their chats readable.
 *
 * Named by its title (`aria-labelledby`), so a screen reader names the notice by its Bot.
 */
export function LostBotNotice({ bot }: { bot: LostBot }) {
  const titleId = useId();
  const deleted = bot.reason === "deleted";
  const Icon = deleted ? IconTrash : IconLock;
  return (
    <Alert
      aria-labelledby={titleId}
      className="mb-2 w-full"
      data-reason={bot.reason}
      data-slot="lost-bot"
      role="status"
      variant="warning"
    >
      <Icon />
      <AlertTitle id={titleId}>
        {deleted
          ? `${bot.botName} was deleted`
          : `${bot.botName} isn't available to you`}
      </AlertTitle>
      <AlertDescription>
        <p>{bot.sentence}</p>
        <p>You can still read this conversation.</p>
      </AlertDescription>
    </Alert>
  );
}
