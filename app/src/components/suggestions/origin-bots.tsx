import { useQuery } from "@tanstack/react-query";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { CheckInItemOriginBot } from "@/lib/api/generated/model";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { cn } from "@/lib/utils";

/**
 * "From Sales, Support": the Bots an item came from, when a Bot raised it from what other Bots found,
 * as a Chief of Staff does. Each Bot's avatar (its orb, or its face in a skin without orbs), overlapping a little as a group's faces do, then their
 * names. Nothing for an item a Bot raised from its own reading (`originBots` absent or empty).
 *
 * The orbs take each Bot's own colors from the person's list of Bots (its `avatarSeed`), so a Bot
 * looks the same here as in the sidebar. A Bot not in the list (hidden, or no longer shared) takes its
 * id as the seed, as a Needs you group does.
 */
export function OriginBots({
  bots: given,
  className,
}: {
  bots: readonly CheckInItemOriginBot[] | undefined;
  className?: string;
}) {
  // Each Bot named by the one rule: the coordinator's reads "Checks across Bots" in the new design.
  const listed = useListedBot();
  const bots = given?.map((bot) => ({
    ...bot,
    name: listed.from(bot.id, bot.name),
  }));
  const seeds = useQuery({
    ...agentListQueryOptions(),
    enabled: Boolean(bots?.length),
    select: (list) => new Map(list.map((bot) => [bot.id, bot.avatarSeed])),
  }).data;
  const finishes = useQuery({
    ...agentListQueryOptions(),
    enabled: Boolean(bots?.length),
    select: (list) => new Map(list.map((bot) => [bot.id, bot.finish])),
  }).data;
  if (!bots?.length) return null;
  return (
    <span
      className={cn("inline-flex min-w-0 items-center gap-1.5", className)}
      data-slot="origin-bots"
    >
      <span aria-hidden className="flex shrink-0 -space-x-1">
        {bots.map((bot) => (
          <span className="rounded-full ring-2 ring-card" key={bot.id}>
            <AbstractAvatar
              finish={finishes?.get(bot.id)}
              name={bot.name}
              seed={seeds?.get(bot.id) || bot.id}
              size={16}
            />
          </span>
        ))}
      </span>
      <span className="min-w-0 truncate">{originWords(bots)}</span>
    </span>
  );
}

/** "From Sales, Support", the names in the order the server gave them. */
export function originWords(
  bots: readonly Pick<CheckInItemOriginBot, "name">[],
) {
  return `From ${bots.map((bot) => bot.name).join(", ")}`;
}
