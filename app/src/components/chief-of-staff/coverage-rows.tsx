import { useQuery } from "@tanstack/react-query";
import { agentListQueryOptions } from "@/lib/agents/queries";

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

/** Each Bot's name, by id, from the person's list of Bots: for a Bot the coverage list doesn't hold. */
export function useBotNames() {
  return useQuery({
    ...agentListQueryOptions(),
    select: (list) => new Map(list.map((bot) => [bot.id, bot.name])),
  }).data;
}

/** What the Bots section of its settings says under its title. */
export const NEW_BOTS_JOIN = "Bots you start using join switched on.";
