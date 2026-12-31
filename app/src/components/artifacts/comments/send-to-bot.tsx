import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  BotTypeahead,
  type ExtraChoice,
} from "@/components/agents/bot-typeahead";
import { IconChevronDown, IconSparkles } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { botsByIdQueryOptions } from "@/lib/agents/queries";

/**
 * "Send to Bot": one press for the Bot a thread goes to by default, and beside it a picker of the
 * person's Bots. The default is the Bot it went to before, when the person may use it; else, for an
 * artifact a Bot made, that Bot (the server picks it when no Bot is named, and refuses one the person
 * can't use). The Bot answers for the person who sent it, with their access, so only Bots they can
 * use are listed. With no default at all, the button itself opens the picker.
 *
 * The picker is a search: the person's pinned Bots (or the first ones by name) until something is
 * typed, then the server's search of every Bot they can use, a page at a time. Only the default Bot
 * is read by id; the list of every Bot is never downloaded to fill it.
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
  const [open, setOpen] = useState(false);
  const byId = useQuery(
    botsByIdQueryOptions(defaultBotId ? [defaultBotId] : []),
  );
  // A Bot the person hid is still theirs to use, but it is not offered here, as their list leaves it out.
  const usable = defaultBotId
    ? byId.data?.find((bot) => bot.id === defaultBotId && !bot.hidden)
    : undefined;
  const reading = defaultBotId !== null && byId.isPending;

  const send = (botId: string | undefined) => {
    setOpen(false);
    onSend(botId);
  };

  const extra: ExtraChoice[] = [
    ...(madeByBot
      ? [
          {
            key: "made-by-bot",
            label: "The Bot that made it",
            media: <IconSparkles className="size-4 text-muted-foreground" />,
            onChoose: () => send(undefined),
          },
        ]
      : []),
    ...(usable
      ? [
          {
            key: `bot-${usable.id}`,
            botId: usable.id,
            label: usable.name,
            media: (
              <BotOrb
                finish={usable.finish}
                name={usable.name}
                seed={usable.avatarSeed}
                size={20}
              />
            ),
            onChoose: () => send(usable.id),
          },
        ]
      : []),
  ];

  const picker = (
    <PopoverContent
      align="end"
      className="w-80 max-w-[calc(100vw-2rem)]"
      collisionPadding={16}
    >
      <PopoverTitle className="px-0.5 text-muted-foreground text-xs">
        Send to
      </PopoverTitle>
      {open ? (
        <BotTypeahead
          avatar={(bot) => (
            <BotOrb
              finish={bot.finish}
              name={bot.name}
              seed={bot.avatarSeed}
              size={20}
            />
          )}
          chooseWord="Send"
          extra={extra}
          label="Bots to send it to"
          name="Search your Bots"
          onChoose={(bot) => send(bot.id)}
          unavailable={() => null}
          variant="inline"
        />
      ) : null}
    </PopoverContent>
  );

  if (!usable && !madeByBot)
    return (
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger
          disabled={disabled || reading}
          render={<Button size="sm" variant="outline" />}
        >
          <IconSparkles data-icon="inline-start" />
          Send to a Bot
          <IconChevronDown data-icon="inline-end" />
        </PopoverTrigger>
        {picker}
      </Popover>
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
          <BotOrb
            finish={usable.finish}
            name={usable.name}
            seed={usable.avatarSeed}
            size={14}
          />
        ) : (
          <IconSparkles data-icon="inline-start" />
        )}
        <span className="max-w-28 truncate">
          {usable ? `Send to ${usable.name}` : "Send to Bot"}
        </span>
      </Button>
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger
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
        </PopoverTrigger>
        {picker}
      </Popover>
    </div>
  );
}
