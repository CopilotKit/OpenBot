import { useQuery } from "@tanstack/react-query";
import type { ComponentType } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { finishAttributes } from "@/lib/finish";

/**
 * A Bot a chat card names, drawn as its orb, the way the app's own pages draw that Bot.
 *
 * A BOT'S COLOUR COMES ONLY FROM ITS SAVED FINISH, with its own seed beside it for a Bot that saved
 * none (`botFinish`). Every Bot a tool answers with carries both beside its name: `avatarSeed` and
 * `finish` on a Bot (`{id, name}`, a row of Bots), `botAvatarSeed` and `botFinish` on something that
 * names its Bot (`botName`).
 *
 * A RESULT AN OLDER SERVER SAVED has neither, and is drawn again after a reload. Its Bot is looked
 * up in the person's own Bots list, which the app already holds (`agentListQueryOptions`), and drawn
 * from that Bot's seed and finish. A Bot the list doesn't have (deleted since, or not theirs to see)
 * is drawn as the neutral orb, never from its id: an id seeds a colour the Bot doesn't have.
 *
 * THE COORDINATOR'S BOT IS THE CHECKS ACROSS BOTS in the new design: drawn as the neutral orb, under
 * the name the one rule gives the answer (settings-tool-card.tsx, `useNamedAnswer`).
 */

/** A Bot a card names: its id and name, and what its orb is drawn from where the result says. */
export type CardBot = {
  id: string;
  name: string;
  /** Its own seed. Absent from a result an older server saved. */
  avatarSeed?: string;
  /** The finish it saved, null when none was chosen. Absent from a result an older server saved. */
  finish?: string | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** A saved finish as a result carries it: a name, null for none, absent when it doesn't say. */
function finishOf(value: unknown): { finish?: string | null } {
  if (typeof value === "string") return { finish: value };
  if (value === null) return { finish: null };
  return {};
}

/** What a Bot's orb is drawn from, as a row that IS the Bot carries it: `avatarSeed`, `finish`. */
export type BotLook = Pick<CardBot, "avatarSeed" | "finish">;

/** A row's `avatarSeed` and `finish`, each only where the result says it. */
export function botLookOf(value: unknown): BotLook {
  if (!isRecord(value)) return {};
  const avatarSeed = text(value.avatarSeed);
  return { ...(avatarSeed ? { avatarSeed } : {}), ...finishOf(value.finish) };
}

/**
 * A Bot as a result names it when the object IS the Bot (`{id, name, avatarSeed, finish}`, or a
 * row's `{botId, name, ...}`), or undefined where it names no Bot. `fallbackName` names a Bot the
 * result gave no name.
 */
export function cardBotOf(
  value: unknown,
  fallbackName?: string,
): CardBot | undefined {
  if (!isRecord(value)) return undefined;
  const id = text(value.id) ?? text(value.botId);
  const name = typeof value.name === "string" ? value.name : fallbackName;
  if (!id || name === undefined) return undefined;
  return { id, name, ...botLookOf(value) };
}

/**
 * The Bot something else names (`botId`, `botName`, `botAvatarSeed`, `botFinish`): a question, an
 * approval, a folder, a stopped message. Undefined where it names no Bot.
 */
export function namedBotOf(value: unknown): CardBot | undefined {
  if (!isRecord(value)) return undefined;
  const id = text(value.botId);
  const name = typeof value.botName === "string" ? value.botName : undefined;
  if (!id || name === undefined) return undefined;
  const avatarSeed = text(value.botAvatarSeed);
  return {
    id,
    name,
    ...(avatarSeed ? { avatarSeed } : {}),
    ...finishOf(value.botFinish),
  };
}

/** A Bot from the person's Bots list, as a card names it. */
export function listedBot(bot: {
  id: string;
  name: string;
  avatarSeed: string;
  finish?: string | null;
}): CardBot {
  return {
    id: bot.id,
    name: bot.name,
    avatarSeed: bot.avatarSeed,
    finish: bot.finish ?? null,
  };
}

/** What a Bot's orb is drawn from: its seed and its saved finish. Null for a Bot nobody knows. */
export type BotColour = { seed: string; finish: string | null };

/**
 * What a Bot's orb is drawn from: the result's own seed and finish, else the person's Bots list's.
 * A result with a seed but no word on its finish (an older server) takes the finish from the list.
 */
export function useBotColour(bot: CardBot): BotColour | null {
  // The coordinator's Bot is the checks across Bots in the new design: no orb of its own.
  const checks = !useListedBot().shows(bot.id);
  const answered = bot.avatarSeed !== undefined;
  const { data: listed } = useQuery({
    ...agentListQueryOptions(),
    select: (agents) => agents.find((agent) => agent.id === bot.id) ?? null,
    enabled: !checks && (!answered || bot.finish === undefined),
  });
  if (checks) return null;
  if (bot.avatarSeed !== undefined)
    return {
      seed: bot.avatarSeed,
      finish: bot.finish !== undefined ? bot.finish : (listed?.finish ?? null),
    };
  if (listed) return { seed: listed.avatarSeed, finish: listed.finish ?? null };
  return null;
}

/**
 * A Bot's orb in a card: the app's avatar (`AbstractAvatar`), in the Bot's saved finish, carrying
 * the finish it is drawn in (`data-finish`) so its colours reach whatever wears them. A Bot nobody
 * knows is the neutral orb.
 */
export function CardBotOrb({
  bot,
  size = 28,
}: {
  bot: CardBot;
  size?: number;
}) {
  const colour = useBotColour(bot);
  if (!colour) return <NeutralOrb name={bot.name} size={size} />;
  return (
    <span
      className="contents"
      data-bot-orb={bot.id}
      {...finishAttributes(colour.seed, colour.finish)}
    >
      <AbstractAvatar
        finish={colour.finish}
        name={bot.name}
        seed={colour.seed}
        size={size}
      />
    </span>
  );
}

/** A Bot this app can't colour: a plain disc in the card's own muted tone, named for who it is. */
function NeutralOrb({ name, size }: { name: string; size: number }) {
  return (
    <span
      aria-label={name}
      className="inline-block shrink-0 rounded-full bg-muted ring-1 ring-border ring-inset"
      data-bot-orb="unknown"
      role="img"
      style={{ height: size, width: size }}
    />
  );
}

/**
 * A card's mark in its header: the Bot it is about as its orb, with the action's icon on a small
 * badge at its foot (as the Bot page's header draws the Bot), or the action's icon alone on its tile
 * while no Bot is known.
 */
export function CardMark({
  icon: Icon,
  bot,
}: {
  icon: ComponentType<{ className?: string }>;
  bot?: CardBot | null | undefined;
}) {
  if (!bot)
    return (
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-background">
        <Icon aria-hidden className="size-4 text-muted-foreground" />
      </span>
    );
  return (
    <span className="relative shrink-0">
      <span className="flex size-8 overflow-hidden rounded-md">
        <CardBotOrb bot={bot} size={32} />
      </span>
      <span className="-right-1 -bottom-1 absolute flex size-4 items-center justify-center rounded-full bg-card ring-1 ring-border">
        <Icon aria-hidden className="size-2.5 text-muted-foreground" />
      </span>
    </span>
  );
}
