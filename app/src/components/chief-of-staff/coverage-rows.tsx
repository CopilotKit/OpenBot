import { useQuery } from "@tanstack/react-query";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { CoordinatorWords } from "@/lib/inbox/design-words";

/** Where what a covered Bot raises goes: to the Chief of Staff, or straight to the person. */
export type Route = "reports" | "direct";

/** A route a newer server sends that this app doesn't know reads as the default, reporting. */
export const routeOf = (route: string): Route =>
  route === "direct" ? "direct" : "reports";

/**
 * Each Bot's look, by id, from the person's list of Bots: a Bot looks the same here as in the
 * sidebar. A Bot not in the list takes its id as the seed.
 */
export function useBotSeeds() {
  return useQuery({
    ...agentListQueryOptions(),
    select: (list) => new Map(list.map((bot) => [bot.id, bot.avatarSeed])),
  }).data;
}

/** The finish somebody chose for each Bot, by id, from the same list: drawn with its seed. */
export function useBotFinishes() {
  return useQuery({
    ...agentListQueryOptions(),
    select: (list) => new Map(list.map((bot) => [bot.id, bot.finish])),
  }).data;
}

/** Each Bot's name, by id, from the person's list of Bots: for a Bot the coverage list doesn't hold. */
export function useBotNames() {
  return useQuery({
    ...agentListQueryOptions(),
    select: (list) => new Map(list.map((bot) => [bot.id, bot.name])),
  }).data;
}

/** What the Bots section of its settings says under its title. */
export const NEW_BOTS_JOIN = "Bots you start using join switched on.";

/**
 * What a Bot's row in the Bots section says under its name: what its switch is set to, and nothing
 * else. On, where what it raises goes; off, that the Chief of Staff doesn't hear from it. Read from
 * the same value the switch shows, so the two can't disagree, while a save is out or after one.
 *
 * FOUND IN DOGFOODING (16 Dec 2026). The row also showed the Bot's own "Proactivity off" beside its
 * name, from another setting on another screen. A person read that badge as what the switch beside
 * it did: switched on, the row still said Proactivity off, and no press changed it. Whether a Bot
 * looks on its own is on its own Proactivity tab, which the row opens. "Not covered", the old line
 * for off, said nothing a person could act on.
 */
export function coverageLine(
  covered: boolean,
  route: Route,
  words: Pick<CoordinatorWords, "reportsTo" | "notIn">,
): string {
  if (!covered) return words.notIn;
  return route === "direct" ? "Reaches you directly" : words.reportsTo;
}
