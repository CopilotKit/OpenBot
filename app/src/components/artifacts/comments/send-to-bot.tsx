import { useQuery } from "@tanstack/react-query";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconChevronDown, IconSparkles } from "@/components/icons";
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
 * "Send to Bot": one press for the Bot a thread goes to by default, and beside it a menu of the
 * person's Bots. The default is the Bot it went to before, when the person may use it; else, for an
 * artifact a Bot made, that Bot (the server picks it when no Bot is named, and refuses one the person
 * can't use). The Bot answers for the person who sent it, with their access, so only Bots they can
 * use are listed. With no default at all, the button itself opens the menu.
 */
export function SendToBotButton({
  defaultBotId,
  madeByBot = false,
  disabled,
  onSend,
}: {
  /** The Bot to offer first, by id: the one the thread went to before. */
  defaultBotId: string | null;
  /** A Bot made the artifact: "Send to Bot" with no Bot named sends it to that one. */
  madeByBot?: boolean;
  disabled?: boolean;
  /** Send it: to the Bot named, or with none to the one that made the artifact. */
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
        {madeByBot ? (
          <DropdownMenuItem onClick={() => onSend(undefined)}>
            <IconSparkles />
            <span className="truncate">The Bot that made it</span>
          </DropdownMenuItem>
        ) : null}
        {mine.length === 0 && !madeByBot ? (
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

  if (!usable && !madeByBot)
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
        onClick={() => onSend(usable?.id)}
        size="sm"
        variant="outline"
      >
        {usable ? (
          <BotOrb name={usable.name} seed={usable.avatarSeed} size={14} />
        ) : (
          <IconSparkles data-icon="inline-start" />
        )}
        <span className="max-w-28 truncate">
          {usable ? `Send to ${usable.name}` : "Send to Bot"}
        </span>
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
