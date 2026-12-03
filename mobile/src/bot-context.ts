import { ApiError, everyPage, ME, ORGANIZATION_ID } from "./api";
import { listDestinations } from "./api/generated/destinations/destinations";
import type { TeamBot } from "./api/generated/model";
import { getTeamBot } from "./api/generated/team-bots/team-bots";
import { listTeams } from "./api/generated/teams/teams";

/**
 * A Bot as it is published, or null while it isn't published (or isn't published to the person): the
 * API answers not found for both.
 */
export async function loadPublished(botId: string): Promise<TeamBot | null> {
  try {
    return (await getTeamBot(ORGANIZATION_ID, botId)).teamBot;
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 404) return null;
    throw failure;
  }
}

/** Every team in the organization, page by page. */
export function everyTeam() {
  return everyPage(
    (page) => listTeams(ORGANIZATION_ID, page),
    (page) => page.teams,
  );
}

/** The places outside OpenBot the person continues conversations with one Bot. */
export async function loadDestinations(botId: string) {
  const all = await everyPage(
    (page) => listDestinations(ORGANIZATION_ID, ME, page),
    (page) => page.destinations,
  );
  return all.filter((destination) => destination.botId === botId);
}
