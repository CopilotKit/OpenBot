import { BotOrb } from "@/components/agents/bot-orb";
import { IconUserCircle02 } from "@/components/icons";

/** The same mark and name in a message and in the draft it came from. */
export function MentionLabel({
  bot,
  name,
}: {
  bot?: { seed: string | null; finish?: string | null };
  name: string;
}) {
  return (
    <>
      {bot ? (
        <BotOrb finish={bot.finish} name={name} seed={bot.seed} size={16} />
      ) : (
        <IconUserCircle02
          aria-hidden
          className="size-4 flex-none text-muted-foreground"
          data-slot="mention-person"
        />
      )}
      <b className="min-w-0 truncate font-[545]" dir="auto">
        {/* A screen reader hears the @ as it was written. */}
        <span className="sr-only">@</span>
        {name}
      </b>
    </>
  );
}
