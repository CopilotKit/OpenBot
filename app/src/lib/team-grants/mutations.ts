import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { replaceAppTeamGrants } from "@/lib/api/generated/bot-grants/bot-grants";
import { replaceSkillTeamGrants } from "@/lib/api/generated/skills/skills";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { type TeamGrants, teamGrantKeys } from "./queries";

const FALLBACK = "Couldn't save the teams it's given to. Try again.";

/**
 * The teams as the server now holds them, from its answer, never guessed from what was sent: in the
 * cache at once, so the dialog closes on them, and read again behind the screen with everything else
 * about grants.
 */
function savedGrants(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  teams: TeamGrants,
) {
  queryClient.setQueryData<TeamGrants>(queryKey, teams);
  inBackground(queryClient.invalidateQueries({ queryKey: teamGrantKeys.all }));
}

/**
 * Grant an app to exactly these teams, taking it from any team left out. An empty list takes it
 * from every team.
 */
export function replaceAppTeamGrantsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      appId: string;
      teams: TeamGrants;
    }): Promise<TeamGrants> =>
      (
        await replaceAppTeamGrants(
          organizationId(),
          variables.appId,
          { teams: variables.teams },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: FALLBACK },
        )
      ).teams,
    onSuccess: (teams, { appId }) =>
      savedGrants(queryClient, teamGrantKeys.app(appId), teams),
  });
}

/**
 * Grant a skill to exactly these teams, taking it from any team left out. An empty list takes it
 * from every team.
 */
export function replaceSkillTeamGrantsMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (variables: {
      skillId: string;
      teams: TeamGrants;
    }): Promise<TeamGrants> =>
      (
        await replaceSkillTeamGrants(
          organizationId(),
          variables.skillId,
          { teams: variables.teams },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: FALLBACK },
        )
      ).teams,
    onSuccess: (teams, { skillId }) =>
      savedGrants(queryClient, teamGrantKeys.skill(skillId), teams),
  });
}
