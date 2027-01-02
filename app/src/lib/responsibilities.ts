import {
  infiniteQueryOptions,
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import {
  completeGoal,
  createGithubEventSource,
  createGoal,
  createGoalTrigger,
  deleteGithubEventSource,
  deleteGoal,
  deleteGoalTrigger,
  disableGoalTrigger,
  enableGoalTrigger,
  getGoalTriggerSecret,
  listGithubEventSources,
  listGoalRuns,
  listGoals,
  listGoalTriggers,
  pauseGoal,
  replaceGoalTriggerSecret,
  resumeGoal,
  runGoal,
  runGoalTriggerSample,
  updateGoal,
  updateGoalTrigger,
} from "@/lib/api/generated/goals/goals";
import type {
  CreateGoalRequest,
  GithubEventSource,
  Goal,
  GoalRun,
  GoalTrigger,
  GoalTriggerConfig,
  GoalTriggerFilter,
  GoalTriggerKind,
  UpdateGoalRequest,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { hinted } from "@/lib/live/hinted";
import { optimisticallyAcross } from "@/lib/optimistic-lists";
import { sharedUseKeys } from "@/lib/plugins/shared-use";
import {
  everyPage,
  RUNS_PAGE,
  type RunsPage,
  routineKeys,
} from "@/lib/routines/queries";

/** A goal: the API's `Goal`. `recurring` runs again and again with no end, and is refused alongside `endsWhenMet`. */
export type ResponsibilityRecord = Goal;
/** One run of a goal, with what the Bot said: the API's `GoalRun`. */
export type ResponsibilityRunRecord = GoalRun;
/** A GitHub repository whose events reach the person's goals: the API's `GithubEventSource`. */
export type GithubBindingRecord = GithubEventSource;
export const responsibilityKeys = {
  all: ["responsibilities"] as const,
  runs: (id: string) => ["responsibilities", id, "runs"] as const,
  bindings: ["responsibilities", "github-bindings"] as const,
  triggers: (id: string) => ["responsibilities", id, "triggers"] as const,
};

/**
 * A fresh key for each write a person asks for. TanStack does not retry a mutation, so each attempt
 * is a new write; a retry of the same write would reuse its key.
 */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

export function responsibilitiesQueryOptions() {
  return queryOptions({
    queryKey: responsibilityKeys.all,
    queryFn: async ({ signal }): Promise<ResponsibilityRecord[]> => {
      const goals = await everyPage(async (params) => {
        const page = await listGoals(organizationId(), params, {
          signal,
          fallback: "Couldn't load your goals. Try again in a moment.",
        });
        return { items: page.goals, nextCursor: page.nextCursor };
      });
      // The API lists goals by when each was made. The screens show the one changed last first.
      return goals.sort((a, b) =>
        a.updatedAt === b.updatedAt ? 0 : a.updatedAt < b.updatedAt ? 1 : -1,
      );
    },
    // Read again when the server says a goal or a routine changed, as the routines are: the Routines
    // list builds a goal's row from both reads.
    ...hinted(["routines", "activity"]),
  });
}
/**
 * A goal's runs, newest first, a page at a time: the newest page, read again when the server says a
 * run started or ended, and older ones on Show more. Never read to the end of a history that only
 * grows (it was, every ten seconds).
 */
export function responsibilityRunsQueryOptions(id: string) {
  return infiniteQueryOptions({
    queryKey: responsibilityKeys.runs(id),
    queryFn: async ({
      pageParam,
      signal,
    }): Promise<RunsPage<ResponsibilityRunRecord>> => {
      const page = await listGoalRuns(
        organizationId(),
        id,
        { limit: RUNS_PAGE, ...(pageParam ? { cursor: pageParam } : {}) },
        {
          signal,
          fallback: "Couldn't load this goal's runs. Try again in a moment.",
        },
      );
      return { runs: page.runs ?? [], nextCursor: page.nextCursor ?? null };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    select: (data): ResponsibilityRunRecord[] =>
      data.pages.flatMap((p) => p.runs),
    ...hinted(["routines", "activity"]),
  });
}
export function githubBindingsQueryOptions() {
  return queryOptions({
    queryKey: responsibilityKeys.bindings,
    queryFn: ({ signal }): Promise<GithubBindingRecord[]> =>
      everyPage(async (params) => {
        const page = await listGithubEventSources(organizationId(), params, {
          signal,
          fallback: "Could not load GitHub event sources",
        });
        return {
          items: page.githubEventSources,
          nextCursor: page.nextCursor,
        };
      }),
  });
}
export async function createResponsibility(
  input: CreateGoalRequest,
): Promise<ResponsibilityRecord> {
  return (
    await createGoal(organizationId(), input, once(), {
      fallback: "Couldn't save the goal. Try again.",
    })
  ).goal;
}
export function updateResponsibility(id: string, patch: UpdateGoalRequest) {
  return updateGoal(organizationId(), id, patch, once(), {
    fallback: "Couldn't save your changes to the goal. Try again.",
  });
}
/**
 * What a person reads when a goal could not be changed and the server said nothing of its own. A
 * sentence each, since a create from the New routine screen quotes it inside its own message.
 */
export const GOAL_ACTION_FALLBACK = {
  pause: "Couldn't pause the goal. Try again.",
  resume: "Couldn't resume the goal. Try again.",
  complete: "Couldn't complete the goal. Try again.",
  run: "Couldn't start the goal. Try again.",
} as const;
const GOAL_ACTIONS = {
  pause: pauseGoal,
  resume: resumeGoal,
  complete: completeGoal,
  run: runGoal,
} as const;
export async function responsibilityAction(
  id: string,
  action: keyof typeof GOAL_ACTION_FALLBACK,
): Promise<void> {
  await GOAL_ACTIONS[action](organizationId(), id, once(), {
    fallback: GOAL_ACTION_FALLBACK[action],
  });
}
/** Delete a goal, and on the server the routines that run it. */
export function deleteResponsibility(id: string) {
  return deleteGoal(organizationId(), id, once(), {
    fallback: "Couldn't delete the goal. Try again.",
  });
}
export async function createGithubBinding(
  repository: string,
  secret: string,
): Promise<GithubBindingRecord> {
  return (
    await createGithubEventSource(
      organizationId(),
      { repository, secret },
      once(),
      { fallback: "Could not connect GitHub events" },
    )
  ).githubEventSource;
}
export function removeGithubBinding(id: string) {
  return deleteGithubEventSource(organizationId(), id, once(), {
    fallback: "Could not disconnect GitHub events",
  });
}

export type TriggerKind = GoalTriggerKind;
export type TriggerFilter = GoalTriggerFilter;
export type TriggerConfig = GoalTriggerConfig;
/**
 * A registered way for an outside event to start a run of a goal: the API's `GoalTrigger`. A trigger
 * that is off acknowledges deliveries but never starts a run. `path` is where a webhook or provider
 * posts, `url` that path on the address the server gives programs, and `address` where mail is sent
 * when the deployment has inbound email.
 */
export type TriggerRecord = GoalTrigger;
/** Which trigger, and the goal it belongs to: the API addresses a trigger under its goal. */
type TriggerRef = Pick<TriggerRecord, "id" | "goalId">;

export function triggersQueryOptions(id: string) {
  return queryOptions({
    queryKey: responsibilityKeys.triggers(id),
    queryFn: ({ signal }): Promise<TriggerRecord[]> =>
      everyPage(async (params) => {
        const page = await listGoalTriggers(organizationId(), id, params, {
          signal,
          fallback: "Could not load triggers",
        });
        return { items: page.triggers, nextCursor: page.nextCursor };
      }),
  });
}
export function createTrigger(
  goalId: string,
  input: { config: TriggerConfig; secret?: string },
): Promise<{ trigger: TriggerRecord; secret: string | null }> {
  return createGoalTrigger(organizationId(), goalId, input, once(), {
    fallback: "Could not add the trigger",
  });
}
/** Rotate a generated secret, or store the provider's newly pasted one. */
export function setTriggerSecret(
  trigger: TriggerRef,
  secret?: string,
): Promise<{ trigger: TriggerRecord; secret: string | null }> {
  return replaceGoalTriggerSecret(
    organizationId(),
    trigger.goalId,
    trigger.id,
    once(),
    secret ? { secret } : {},
    { fallback: "Could not change the trigger secret" },
  );
}
export async function revealTriggerSecret(
  trigger: TriggerRef,
): Promise<string | null> {
  return (
    await getGoalTriggerSecret(organizationId(), trigger.goalId, trigger.id, {
      fallback: "Could not read the trigger secret",
    })
  ).secret;
}
export function removeTrigger(trigger: TriggerRef) {
  return deleteGoalTrigger(
    organizationId(),
    trigger.goalId,
    trigger.id,
    once(),
    { fallback: "Could not remove the trigger" },
  );
}

/** Change what a trigger listens for. Its kind, address and key stay as they are. */
export function updateTrigger(trigger: TriggerRef, config: TriggerConfig) {
  return updateGoalTrigger(
    organizationId(),
    trigger.goalId,
    trigger.id,
    { config },
    once(),
    { fallback: "Couldn't save the trigger. Try again." },
  );
}

/** Start the goal now with a sample of an event the trigger listens for. Accepted, not finished. */
export function sampleTrigger(trigger: TriggerRef) {
  return runGoalTriggerSample(
    organizationId(),
    trigger.goalId,
    trigger.id,
    once(),
    { fallback: "Couldn't run the sample. Try again." },
  );
}

export function setTriggerEnabled(trigger: TriggerRef, enabled: boolean) {
  return (enabled ? enableGoalTrigger : disableGoalTrigger)(
    organizationId(),
    trigger.goalId,
    trigger.id,
    once(),
    { fallback: "Could not change the trigger" },
  );
}

/** The GitHub event sources read again behind the screen, whatever the write came to. */
const settleGithub = (queryClient: QueryClient) => () =>
  inBackground(
    queryClient.invalidateQueries({ queryKey: responsibilityKeys.bindings }),
  );

export function createGithubBindingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      repository,
      secret,
    }: {
      repository: string;
      secret: string;
    }) => createGithubBinding(repository, secret),
    // On the list at once, as the server answered it.
    onSuccess: (binding) =>
      queryClient.setQueryData<GithubBindingRecord[]>(
        responsibilityKeys.bindings,
        (bindings) =>
          bindings && [
            ...bindings.filter((one) => one.id !== binding.id),
            binding,
          ],
      ),
    onSettled: settleGithub(queryClient),
  });
}
export function removeGithubBindingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: removeGithubBinding,
    // Off the list once the server has disconnected it.
    onSuccess: (_done, id) =>
      queryClient.setQueryData<GithubBindingRecord[]>(
        responsibilityKeys.bindings,
        (bindings) => bindings?.filter((one) => one.id !== id),
      ),
    onSettled: settleGithub(queryClient),
  });
}

/** Every goal read again behind the screen: a write here is done when the server answers. */
const settleResponsibilities = (queryClient: QueryClient) =>
  inBackground(
    queryClient.invalidateQueries({ queryKey: responsibilityKeys.all }),
  );

/** A goal as the server just answered it, on the list of goals its page and Routines read. */
function putGoal(queryClient: QueryClient, goal: ResponsibilityRecord) {
  queryClient.setQueryData<ResponsibilityRecord[]>(
    responsibilityKeys.all,
    (goals) => goals?.map((one) => (one.id === goal.id ? goal : one)),
  );
}

export function updateResponsibilityMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      id,
      patch,
    }: {
      id: string;
      /** Only the fields the person changed (use-draft.ts), so a stale page writes nothing else. */
      patch: Partial<{
        title: string;
        instruction: string;
        successCriteria: string;
      }>;
    }) => updateResponsibility(id, patch as UpdateGoalRequest),
    onSuccess: (answer) => {
      if (answer?.goal) putGoal(queryClient, answer.goal);
      settleResponsibilities(queryClient);
    },
  });
}

/** The writes that pause and resume goals, so the refetch after them waits for the last. */
export const responsibilityActionMutationKey = [
  ...responsibilityKeys.all,
  "action",
] as const;

type GoalAction = {
  id: string;
  action: "pause" | "resume" | "complete" | "run";
};

/**
 * Pause, resume, complete or run a responsibility now.
 *
 * PAUSE AND RESUME ARE ITS ON SWITCH (here and on Routines): the goal says the pressed state from the
 * frame it is pressed in, the switch waits while the server decides, and a refusal puts it back. The
 * goals are read again behind the screen once the last of them is settled.
 *
 * COMPLETE IS SHOWN WHEN THE SERVER HAS DONE IT. Its answer says nothing of the goal, and completing
 * switches off the routines that serve it, on the server, before the answer returns. So the list of
 * goals alone is read before the press lets go, and the rest (the routines, every goal's runs and
 * triggers) behind the screen. A run can also complete a goal, but it is accepted (202) and finishes
 * later, so refreshing routines now would see nothing new: the server's `routines` hint reads them
 * once it has. Pause and resume leave routines as they were.
 */
export function responsibilityActionMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({ id, action }: GoalAction) =>
      responsibilityAction(id, action),
    ...optimisticallyAcross<GoalAction>(queryClient, {
      mutationKey: responsibilityActionMutationKey,
      queryKey: () => responsibilityKeys.all,
      apply: (data, { id, action }) =>
        // The list of goals, and none of the runs, triggers or sources under the same key.
        Array.isArray(data) && (action === "pause" || action === "resume")
          ? (data as ResponsibilityRecord[]).map((goal) =>
              goal.id === id
                ? { ...goal, status: action === "pause" ? "paused" : "active" }
                : goal,
            )
          : undefined,
      refresh: ({ action }) =>
        action === "complete" ? [] : [responsibilityKeys.all],
    }),
    onSuccess: async (_data, { action }) => {
      if (action !== "complete") return;
      inBackground(
        queryClient.invalidateQueries({
          queryKey: responsibilityKeys.all,
          predicate: (query) => query.queryKey.length > 1,
        }),
        queryClient.invalidateQueries({ queryKey: routineKeys.all }),
      );
      await queryClient.invalidateQueries({
        queryKey: responsibilityKeys.all,
        exact: true,
      });
    },
  });
}

/**
 * Delete a goal. The server deletes the routines that run it too, so both lists are refreshed.
 * The goal's own runs and triggers stop existing, so they are removed rather than refetched: a
 * refetch would ask for a goal that is gone and answer 404.
 */
/** Every goal delete, so the goal's page can tell it was deleted from there. */
export const deleteResponsibilityMutationKey = [
  ...responsibilityKeys.all,
  "delete",
] as const;

export function deleteResponsibilityMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: deleteResponsibilityMutationKey,
    mutationFn: (id: string) => deleteResponsibility(id),
    onSuccess: (_result, id) => {
      queryClient.removeQueries({ queryKey: responsibilityKeys.runs(id) });
      queryClient.removeQueries({ queryKey: responsibilityKeys.triggers(id) });
      // Off the list once the server has deleted it; the lists read again behind the screen.
      queryClient.setQueryData<ResponsibilityRecord[]>(
        responsibilityKeys.all,
        (goals) => goals?.filter((goal) => goal.id !== id),
      );
      inBackground(
        queryClient.invalidateQueries({
          queryKey: responsibilityKeys.all,
          predicate: (query) => query.queryKey[1] !== id,
        }),
        queryClient.invalidateQueries({ queryKey: routineKeys.all }),
      );
    },
  });
}

/** A goal's triggers read again behind the screen. */
const settleTriggers = (queryClient: QueryClient, responsibilityId: string) =>
  inBackground(
    queryClient.invalidateQueries({
      queryKey: responsibilityKeys.triggers(responsibilityId),
    }),
  );

/** A goal's triggers with `change` made to them, as the server just answered. */
const onTriggers = (
  queryClient: QueryClient,
  goalId: string,
  change: (triggers: TriggerRecord[]) => TriggerRecord[],
) =>
  queryClient.setQueryData<TriggerRecord[]>(
    responsibilityKeys.triggers(goalId),
    (triggers) => triggers && change(triggers),
  );

/** One trigger as the server just answered it, in place on its goal's list, or added last. */
const putTrigger = (queryClient: QueryClient, trigger: TriggerRecord) =>
  onTriggers(queryClient, trigger.goalId, (triggers) =>
    triggers.some((one) => one.id === trigger.id)
      ? triggers.map((one) => (one.id === trigger.id ? trigger : one))
      : [...triggers, trigger],
  );

/**
 * Add a trigger. A new trigger is a new way a shared app gets called, so the approval it needs may
 * have changed: the shared-use requests are refreshed alongside the triggers.
 */
export function createTriggerMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      responsibilityId,
      input,
    }: {
      responsibilityId: string;
      input: { config: TriggerConfig; secret?: string };
    }) => createTrigger(responsibilityId, input),
    onSuccess: (created, { responsibilityId }) => {
      if (created?.trigger) putTrigger(queryClient, created.trigger);
      settleTriggers(queryClient, responsibilityId);
      inBackground(
        queryClient.invalidateQueries({
          queryKey: sharedUseKeys.requests(),
        }),
      );
    },
  });
}

/**
 * Read a trigger's write-only secret on demand. No `queryClient` and no `onSuccess`: it changes
 * nothing and caches nothing, so there is nothing to invalidate, and the secret lives only in the
 * row that asked for it.
 */
export function revealTriggerSecretMutationOptions() {
  return mutationOptions({ mutationFn: revealTriggerSecret });
}

/** Rotate a generated secret, or store the provider's newly pasted one. */
export function setTriggerSecretMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      trigger,
      secret,
    }: {
      trigger: TriggerRef;
      secret?: string;
    }) => setTriggerSecret(trigger, secret),
    onSuccess: (result, { trigger }) => {
      if (result?.trigger) putTrigger(queryClient, result.trigger);
      settleTriggers(queryClient, trigger.goalId);
    },
  });
}

export function removeTriggerMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (trigger: TriggerRef) => removeTrigger(trigger),
    // Off its goal's list once the server has removed it.
    onSuccess: (_result, trigger) => {
      onTriggers(queryClient, trigger.goalId, (triggers) =>
        triggers.filter((one) => one.id !== trigger.id),
      );
      settleTriggers(queryClient, trigger.goalId);
    },
  });
}

/**
 * Change what a trigger listens for (Edit trigger). A change can make a shared app reachable in a new
 * way, as adding one can, so the shared-use requests are read again too.
 */
export function updateTriggerMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      trigger,
      config,
    }: {
      trigger: TriggerRef;
      config: TriggerConfig;
    }) => updateTrigger(trigger, config),
    onSuccess: (result, { trigger }) => {
      if (result?.trigger) putTrigger(queryClient, result.trigger);
      settleTriggers(queryClient, trigger.goalId);
      inBackground(
        queryClient.invalidateQueries({ queryKey: sharedUseKeys.requests() }),
      );
    },
  });
}

/**
 * Run a trigger's sample: its goal starts now as if the trigger had received an event. The run is
 * accepted, not finished, so the goal's runs and the list's running state are read again.
 */
export function sampleTriggerMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (trigger: TriggerRef) => sampleTrigger(trigger),
    onSuccess: (_accepted, trigger) =>
      inBackground(
        queryClient.invalidateQueries({
          queryKey: responsibilityKeys.runs(trigger.goalId),
        }),
        queryClient.invalidateQueries({
          queryKey: responsibilityKeys.all,
          exact: true,
        }),
      ),
  });
}

type TriggerSwitch = { trigger: TriggerRef; enabled: boolean };

/**
 * Switch a trigger on or off; a paused trigger acknowledges deliveries but never starts a run. The
 * switch says the pressed state at once, waits while the server decides, and goes back on a
 * refusal; the goal's triggers are read again behind the screen.
 */
export function setTriggerEnabledMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({ trigger, enabled }: TriggerSwitch) =>
      setTriggerEnabled(trigger, enabled),
    ...optimisticallyAcross<TriggerSwitch>(queryClient, {
      mutationKey: [...responsibilityKeys.all, "trigger-switch"],
      queryKey: ({ trigger }) => responsibilityKeys.triggers(trigger.goalId),
      apply: (data, { trigger, enabled }) =>
        (data as TriggerRecord[]).map((one) =>
          one.id === trigger.id ? { ...one, enabled } : one,
        ),
    }),
    onSuccess: (result) => {
      if (result?.trigger) putTrigger(queryClient, result.trigger);
    },
  });
}
