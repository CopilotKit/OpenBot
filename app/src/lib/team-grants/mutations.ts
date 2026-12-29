import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  replaceAppTeamGrants,
  updateAppTeamGrants,
} from "@/lib/api/generated/bot-grants/bot-grants";
import {
  replaceSkillTeamGrants,
  updateSkillTeamGrants,
} from "@/lib/api/generated/skills/skills";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import {
  applyListChange,
  type ListChange,
  takesListEntryChanges,
} from "@/lib/list-change";
import {
  appTeamGrantsQueryOptions,
  skillTeamGrantsQueryOptions,
  type TeamGrants,
  teamGrantKeys,
} from "./queries";
import type { TeamGrantsChange } from "@/lib/api/generated/model";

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

/** A change as the API names it, each side only when it names a team. */
function body(change: ListChange<string>) {
  return {
    ...(change.add.length > 0 ? { addTeams: change.add } : {}),
    ...(change.remove.length > 0 ? { removeTeams: change.remove } : {}),
  } as TeamGrantsChange;
}

/**
 * Grant an app to the teams ticked since the dialog opened and take it from the ones unticked; every
 * other team stays as the server holds it (list-change.ts), so a team another admin granted it to or
 * took it from in the meantime is kept as they left it.
 *
 * A server that doesn't say `listEntryChanges` takes the whole list: it is worked out from the
 * teams as last read, which the screen keeps reading behind the dialog, not the ones it opened with.
 */
export function changeAppTeamGrantsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      appId: string;
      change: ListChange<string>;
    }): Promise<TeamGrants> => {
      const { appId, change } = variables;
      if (await takesListEntryChanges(queryClient))
        return (
          await updateAppTeamGrants(
            organizationId(),
            appId,
            body(change),
            { "Idempotency-Key": idempotencyKey() },
            { fallback: FALLBACK },
          )
        ).teams;
      const now = queryClient.getQueryData(
        appTeamGrantsQueryOptions(appId).queryKey,
      );
      return (
        await replaceAppTeamGrants(
          organizationId(),
          appId,
          { teams: applyListChange(now ?? [], change) },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: FALLBACK },
        )
      ).teams;
    },
    onSuccess: (teams, { appId }) =>
      savedGrants(queryClient, teamGrantKeys.app(appId), teams),
  });
}

/**
 * Grant a skill to the teams ticked since the dialog opened and take it from the ones unticked, as
 * {@link changeAppTeamGrantsMutationOptions} does for an app.
 */
export function changeSkillTeamGrantsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      skillId: string;
      change: ListChange<string>;
    }): Promise<TeamGrants> => {
      const { skillId, change } = variables;
      if (await takesListEntryChanges(queryClient))
        return (
          await updateSkillTeamGrants(
            organizationId(),
            skillId,
            body(change),
            { "Idempotency-Key": idempotencyKey() },
            { fallback: FALLBACK },
          )
        ).teams;
      const now = queryClient.getQueryData(
        skillTeamGrantsQueryOptions(skillId).queryKey,
      );
      return (
        await replaceSkillTeamGrants(
          organizationId(),
          skillId,
          { teams: applyListChange(now ?? [], change) },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: FALLBACK },
        )
      ).teams;
    },
    onSuccess: (teams, { skillId }) =>
      savedGrants(queryClient, teamGrantKeys.skill(skillId), teams),
  });
}
