/**
 * The organization's teams, as a Bot's publishing and sharing screens find and name them: a search, a page at a time,
 * rather than every team read to name the few a Bot is published or assigned to.
 */
import { useQueries } from "@tanstack/react-query";
import { ORGANIZATION_ID } from "./api";
import type { Team } from "./api/generated/model";
import { getTeam, listTeams } from "./api/generated/teams/teams";
import type { LoadPages } from "./load-pages";

/**
 * The teams whose name holds `search` (every team for none), in the order they were made, a page at a time. An
 * OpenBot from before the search answers every team, so each page is kept to the search here too.
 */
export function teamsFound(search: string): LoadPages<Team> {
  const term = search.trim();
  const words = term.toLocaleLowerCase();
  return {
    queryKey: ["teams", "found", term],
    readPage: async (page) => {
      const answer = await listTeams(ORGANIZATION_ID, {
        ...page,
        ...(term ? { search: term } : {}),
      });
      return {
        items: words
          ? answer.teams.filter((team) =>
              team.name.toLocaleLowerCase().includes(words),
            )
          : answer.teams,
        nextCursor: answer.nextCursor,
      };
    },
  };
}

/**
 * The teams named by `ids`, each read by itself and kept: a Bot is published or assigned to a few. One that is gone
 * isn't among them, and the screen says so in its own words.
 */
export function useTeamsNamed(
  ids: readonly string[],
  enabled: boolean,
): Team[] {
  const results = useQueries({
    queries: [...new Set(ids)].map((teamId) => ({
      queryKey: ["teams", "one", teamId],
      queryFn: async () => (await getTeam(ORGANIZATION_ID, teamId)).team,
      enabled,
      // A gone team is not found: asked once, not again.
      retry: false,
    })),
  });
  return results.flatMap((result) => (result.data ? [result.data] : []));
}
