import {
  type InfiniteData,
  mutationOptions,
  type QueryClient,
} from "@tanstack/react-query";
import type {
  CreateTeamRequest,
  TeamModelsChange,
  TeamRole,
  UpdateTeamRequest,
} from "@/lib/api/generated/model";
import {
  createTeam,
  deleteTeam,
  deleteTeamModels,
  putTeamMember,
  removeTeamMember,
  replaceTeamModels,
  updateTeam,
  updateTeamModels,
} from "@/lib/api/generated/teams/teams";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import {
  applyListChange,
  type ListChange,
  takesListEntryChanges,
} from "@/lib/list-change";
import { modelKeys } from "@/lib/models/queries";
import { teamBotKeys } from "@/lib/team-bots";
import {
  type TeamList,
  type TeamModelList,
  type TeamPeoplePage,
  type TeamPerson,
  type TeamSummary,
  teamKeys,
  teamModelsQueryOptions,
} from "./queries";

/** What creating a team takes: the API's own request. */
export type TeamInput = CreateTeamRequest;

/** What changing a team takes. A field left out stays as it is; a null parent takes it out from under one. */
export type TeamChange = UpdateTeamRequest;

const FALLBACK = "Couldn't save the team. Try again.";

/** A fresh key for each write a person asks for. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

const invalidateTeams = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: teamKeys.all });

/**
 * A team as the server just answered it, on its own page's read, so the page a create or a change
 * leads to draws it at once. The refetch that follows (`inBackground`) brings the lists in step.
 */
function putTeam(queryClient: QueryClient, team: TeamSummary) {
  queryClient.setQueryData(teamKeys.detail(team.id), team);
}

export function createTeamMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: TeamInput): Promise<TeamSummary> =>
      (
        await createTeam(organizationId(), input, once(), {
          fallback: FALLBACK,
        })
      ).team,
    onSuccess: (team) => {
      putTeam(queryClient, team);
      inBackground(invalidateTeams(queryClient));
    },
  });
}

export function updateTeamMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      teamId: string;
      change: TeamChange;
    }): Promise<TeamSummary> =>
      (
        await updateTeam(
          organizationId(),
          variables.teamId,
          variables.change,
          once(),
          { fallback: FALLBACK },
        )
      ).team,
    onSuccess: (team) => {
      putTeam(queryClient, team);
      inBackground(invalidateTeams(queryClient));
    },
  });
}

/**
 * Whether a cached teams read is about one team: its page, its people or its models
 * (`teamKeys.detail`, `.members`, `.models`, each with the team's id third).
 */
export function aboutTeam(queryKey: readonly unknown[], teamId: string) {
  return queryKey[0] === teamKeys.all[0] && queryKey[2] === teamId;
}

/**
 * Delete a team. Its people stay in the organization and lose what the team was given, so the Bots
 * published to it are read again too, and the models people may pick.
 *
 * NOT THE DELETED TEAM'S OWN READS. Its page is still on screen when the delete answers, and read
 * again it is "Couldn't find that team." until the page leaves, which flashed red for a moment after
 * a delete somebody asked for. They are left as they were, for the page that is leaving, and the
 * caller drops them once it has gone (`forgetTeam`).
 */
export function deleteTeamMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (teamId: string): Promise<void> => {
      await deleteTeam(organizationId(), teamId, once(), {
        fallback: FALLBACK,
      });
    },
    onSuccess: (_data, teamId) => {
      // Off the list a delete leads back to, at once.
      queryClient.setQueryData<TeamList>(teamKeys.list(), (list) =>
        list
          ? { ...list, teams: list.teams.filter((team) => team.id !== teamId) }
          : list,
      );
      inBackground(
        queryClient.invalidateQueries({
          queryKey: teamKeys.all,
          predicate: (query) => !aboutTeam(query.queryKey, teamId),
        }),
        queryClient.invalidateQueries({ queryKey: teamBotKeys.all }),
        queryClient.invalidateQueries({ queryKey: modelKeys.all }),
      );
    },
  });
}

/** Drop a deleted team's reads, once nothing on screen shows them. */
export function forgetTeam(queryClient: QueryClient, teamId: string) {
  queryClient.removeQueries({
    queryKey: teamKeys.all,
    predicate: (query) => aboutTeam(query.queryKey, teamId),
  });
}

/** The writes that put a person in a team or change their role, read by each person's row. */
export const putTeamMemberKey = ["teams", "put-member"] as const;

/** Put a member of the organization in a team with a role, or change the role of somebody in it. */
export function putTeamMemberMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: putTeamMemberKey,
    mutationFn: async (variables: {
      teamId: string;
      memberId: string;
      role: TeamRole;
    }): Promise<TeamPerson> =>
      (
        await putTeamMember(
          organizationId(),
          variables.teamId,
          variables.memberId,
          { role: variables.role },
          once(),
          { fallback: FALLBACK },
        )
      ).member,
    /*
     * Waited for: a role is changed in place, and its select shows the chosen role only while this
     * is pending (`shownRole` in components/teams/team-page.tsx), so the read that carries it lands
     * first. Only the team's people, though: the rest of the teams' reads are read again behind the
     * screen, where they used to hold the select for every team's page, people and models.
     */
    onSuccess: (_member, { teamId }) => {
      inBackground(
        queryClient.invalidateQueries({
          queryKey: teamKeys.all,
          predicate: (query) =>
            !isUnder(query.queryKey, teamKeys.members(teamId)),
        }),
      );
      return queryClient.invalidateQueries({
        queryKey: teamKeys.members(teamId),
      });
    },
  });
}

/** Whether `key` is `prefix` or a key under it. */
const isUnder = (key: readonly unknown[], prefix: readonly unknown[]) =>
  prefix.every((part, index) => key[index] === part);

const MODELS_FALLBACK = "Couldn't save this team's models. Try again.";

/**
 * A team's models changed: the server's answer is the team's list now, so it is drawn from that, and
 * the Save closes on it. The teams' reads are read again behind the screen, and so is the model
 * catalogue, which the server narrows by the reader's teams: an admin in the team sees the
 * composer's picker follow at once, without waiting out the catalogue's five minutes. The dialog used
 * to stay on "Saving…" until both had been read again.
 */
const teamModelsChanged = (
  queryClient: QueryClient,
  teamId: string,
  models: TeamModelList,
) => {
  queryClient.setQueryData(teamKeys.models(teamId), models);
  inBackground(
    invalidateTeams(queryClient),
    queryClient.invalidateQueries({ queryKey: modelKeys.all }),
  );
};

/** The models a team sets once they are cleared: none, so its people run what the organization allows. */
const NO_TEAM_MODELS: TeamModelList = {
  models: null,
  updatedBy: null,
  updatedAt: null,
};

/**
 * Change the models a team's people may run: the ones ticked since the dialog opened go on, the ones
 * unticked come off, and every other model stays as the server holds it (list-change.ts), so a
 * model another admin added or took off in the meantime is kept as they left it. Only an owner or
 * an admin of the organization may.
 *
 * A server that doesn't say `listEntryChanges` takes the whole list: it is worked out from the list
 * as last read, which the screen keeps reading behind the dialog, not the one the dialog opened with.
 */
export function changeTeamModelsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      teamId: string;
      change: ListChange<string>;
    }): Promise<TeamModelList> => {
      const { teamId, change } = variables;
      if (await takesListEntryChanges(queryClient))
        return updateTeamModels(
          organizationId(),
          teamId,
          {
            ...(change.add.length > 0 ? { addModels: change.add } : {}),
            ...(change.remove.length > 0
              ? { removeModels: change.remove }
              : {}),
          } as TeamModelsChange,
          once(),
          { fallback: MODELS_FALLBACK },
        );
      const now = queryClient.getQueryData(
        teamModelsQueryOptions(teamId).queryKey,
      );
      return replaceTeamModels(
        organizationId(),
        teamId,
        { models: applyListChange(now?.models ?? [], change) },
        once(),
        { fallback: MODELS_FALLBACK },
      );
    },
    onSuccess: (models, { teamId }) =>
      teamModelsChanged(queryClient, teamId, models),
  });
}

/** Clear a team's models, so its people run everything the organization allows. Admins only. */
export function deleteTeamModelsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (teamId: string): Promise<void> => {
      await deleteTeamModels(organizationId(), teamId, once(), {
        fallback: MODELS_FALLBACK,
      });
    },
    onSuccess: (_done, teamId) =>
      teamModelsChanged(queryClient, teamId, NO_TEAM_MODELS),
  });
}

/** A team's people without one person, whichever way the read holds them: all, or a page at a time. */
function withoutMember(data: unknown, memberId: string): unknown {
  if (Array.isArray(data))
    return (data as TeamPerson[]).filter((person) => person.id !== memberId);
  const paged = data as InfiniteData<TeamPeoplePage> | undefined;
  if (paged && Array.isArray(paged.pages))
    return {
      ...paged,
      pages: paged.pages.map((page) => ({
        ...page,
        members: page.members.filter((person) => person.id !== memberId),
      })),
    };
  // Who of a search is in the team (`memberMatches`) is read again behind the screen.
  return data;
}

/** The writes that take a person out of a team, read by its rows. */
export const removeTeamMemberKey = ["teams", "remove-member"] as const;

/**
 * Take a person out of a team. Anybody may take themselves out.
 *
 * OFF THE TEAM'S LISTS FROM THE PRESS (TanStack Query's optimistic update through the cache), so
 * Remove and Leave no longer wait on every teams read: they used to keep every Remove, Leave and role
 * control disabled until the whole teams root had been read again. A refusal puts the person back,
 * where they were, and the page says why. The teams' reads are read again behind the screen either
 * way, once the last removal in flight has settled.
 */
export function removeTeamMemberMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: removeTeamMemberKey,
    mutationFn: async (variables: {
      teamId: string;
      memberId: string;
    }): Promise<void> => {
      await removeTeamMember(
        organizationId(),
        variables.teamId,
        variables.memberId,
        once(),
        { fallback: FALLBACK },
      );
    },
    onMutate: async ({ teamId, memberId }) => {
      const people = { queryKey: teamKeys.members(teamId) };
      await queryClient.cancelQueries(people);
      const before = queryClient.getQueriesData(people);
      queryClient.setQueriesData(people, (data: unknown) =>
        withoutMember(data, memberId),
      );
      return { before };
    },
    onError: (_error, _variables, kept) => {
      for (const [key, data] of kept?.before ?? [])
        queryClient.setQueryData(key, data);
    },
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: removeTeamMemberKey }) === 1)
        inBackground(invalidateTeams(queryClient));
    },
  });
}
