import { IconChevronDown, IconSparkles } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { BotOrb } from "@/components/agents/bot-orb";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { agentListQueryOptions } from "@/lib/agents/queries";

/**
 * "Send to Bot": one press for the Bot a thread goes to by default (the one it went to before, else
 * the one that made the artifact), and beside it a menu of the person's other Bots. The Bot answers
 * for the person who sent it, with their access, so only Bots they can use are offered. When the
 * default isn't one of theirs, the button itself opens the menu.
 */
export function SendToBotButton({
  defaultBotId,
  disabled,
  onSend,
}: {
  defaultBotId: string | null;
  disabled?: boolean;
  onSend: (botId: string | undefined) => void;
}) {
  const bots = useQuery(agentListQueryOptions());
  const mine = bots.data ?? [];
  const usable = defaultBotId
    ? mine.find((bot) => bot.id === defaultBotId)
    : undefined;
  const others = mine.filter((bot) => bot.id !== usable?.id);

  const menu = (
    <DropdownMenuContent align="end" className="w-56">
      <DropdownMenuGroup>
        <DropdownMenuLabel>Send to</DropdownMenuLabel>
        {mine.length === 0 ? (
          <DropdownMenuItem disabled>You have no Bots yet</DropdownMenuItem>
        ) : (
          (usable ? [usable, ...others] : others).map((bot) => (
            <DropdownMenuItem key={bot.id} onClick={() => onSend(bot.id)}>
              <BotOrb name={bot.name} seed={bot.avatarSeed} size={16} />
              <span className="truncate">{bot.name}</span>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuGroup>
    </DropdownMenuContent>
  );

  if (!usable)
    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={disabled || bots.isPending}
          render={<Button size="sm" variant="outline" />}
        >
          <IconSparkles data-icon="inline-start" />
          Send to a Bot
          <IconChevronDown data-icon="inline-end" />
        </DropdownMenuTrigger>
        {menu}
      </DropdownMenu>
    );

  return (
    <div className="flex items-center" data-slot="button-group">
      <Button
        className="rounded-r-none"
        disabled={disabled}
        onClick={() => onSend(usable.id)}
        size="sm"
        variant="outline"
      >
        <BotOrb name={usable.name} seed={usable.avatarSeed} size={14} />
        <span className="max-w-28 truncate">Send to {usable.name}</span>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="Send to another Bot"
          disabled={disabled}
          render={
            <Button
              className="-ml-px rounded-l-none"
              size="icon-sm"
              variant="outline"
            />
          }
        >
          <IconChevronDown />
        </DropdownMenuTrigger>
        {menu}
      </DropdownMenu>
    </div>
  );
}
