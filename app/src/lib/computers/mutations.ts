import {
  type InfiniteData,
  mutationOptions,
  type QueryClient,
} from "@tanstack/react-query";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import {
  addBoundaryRule,
  deleteBoundaryRule,
  updateBoundaries,
  updateBoundaryRule,
} from "@/lib/api/generated/boundaries/boundaries";
import {
  clearComputerBrowser,
  pauseComputer,
  resetComputer,
  restoreComputer,
  resumeComputer,
  stopComputer,
  updateComputer,
} from "@/lib/api/generated/computers/computers";
import type {
  BoundaryMode,
  BoundaryRuleChange,
  BoundaryRuleNew,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { botBrowserKeys } from "@/lib/bot-browser/queries";
import { inBackground } from "@/lib/in-background";
import { clearActivity } from "./activity";
import {
  type ActionPolicy,
  type ComputerFleet,
  type ComputerFleetPage,
  type ComputerProfile,
  type ComputerRestoreRun,
  type ComputerSnapshots,
  type ComputerStatus,
  computerKeys,
} from "./queries";

/**
 * Stopping frees the container; resetting also deletes the browser profiles on it; updating moves
 * the computer onto the current image and keeps the profiles.
 */
export type ComputerAction = "stop" | "reset" | "update";

const PAST: Record<ComputerAction, string> = {
  stop: "stopped",
  reset: "reset",
  update: "updated",
};

function invalidateComputers(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: computerKeys.all });
}

/**
 * Every computer read again, behind the screen: the list, each Bot's computer, the saved copies and
 * the boundary. A write here is done when the server answers, and the screen draws that answer.
 */
const refreshComputers = (queryClient: QueryClient) =>
  inBackground(invalidateComputers(queryClient));

/**
 * The rows of the computers list one stop, reset or update named: the whole computer, or one
 * Bot's seat on it.
 */
const named =
  (target: { computer: string; botId?: string }) => (row: ComputerProfile) =>
    row.computer === target.computer &&
    (target.botId === undefined || row.botId === target.botId);

/** Every stop, reset and update, so each row of the list can tell its own from another's. */
export const computerStateMutationKey = [...computerKeys.all, "state"] as const;

/**
 * Every computers list held, with what the server said it did to the rows it named: each search and
 * each Bot's list is read a page at a time under `fleet`, so the answer goes into every page of every
 * one of them, not into a single list the screen no longer reads.
 */
function onTheList(
  queryClient: QueryClient,
  target: { computer: string; botId?: string },
  change: (row: ComputerProfile) => ComputerProfile,
) {
  const rows = <Held extends ComputerFleet>(fleet: Held): Held => ({
    ...fleet,
    computers: fleet.computers.map((row) =>
      named(target)(row) ? change(row) : row,
    ),
  });
  queryClient.setQueriesData<
    ComputerFleet | InfiniteData<ComputerFleetPage, unknown>
  >({ queryKey: computerKeys.fleet() }, (held) => {
    if (!held) return held;
    if ("pages" in held)
      return { ...held, pages: held.pages.map((page) => rows(page)) };
    return rows(held);
  });
}

/**
 * An administrator clearing one Bot's browser on a computer (`clearComputerBrowser`): its cookies,
 * site storage and history, which signs that Bot out of every site. Files, the person's Vault and
 * conversations stay. The server refuses a computer in use (409 `COMPUTER_IN_USE`); the page then
 * says so and keeps everything as it was, so nothing here changes the list before the answer.
 */
export function clearComputerBrowserMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: [...computerKeys.all, "clear-browser"] as const,
    mutationFn: (variables: { computer: string; botId: string }) =>
      clearComputerBrowser(
        organizationId(),
        { computer: variables.computer, botId: variables.botId },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "The browser could not be cleared." },
      ),
    onSuccess: () => {
      // The Bot is signed out of every site, so its sign-ins read again.
      inBackground(
        queryClient.invalidateQueries({
          queryKey: [...botBrowserKeys.all, "sign-ins"],
        }),
      );
      return refreshComputers(queryClient);
    },
  });
}

/** What a reset names: whose computer, as `person:<id>` or `bot:<id>`, and on a shared one the Bot's seat. */
export type ResetTarget = { computer: string; botId?: string };

/**
 * The Bots whose Activity in this browser ran on the computer a reset deleted.
 *
 * A reset names a computer, and Activity is kept per Bot, so this is the one place the two meet. It
 * used to forget a Bot only when the reset named one, and only the calls the resetting page had read,
 * which on Admin is none. An isolated Bot's computer is that Bot's. A seat on a person's computer is
 * that Bot's on it. A whole person's computer runs every Bot they use apart from isolated ones, and on
 * a shared computer that is every Bot. Another person's computer ran nothing this browser lists: its
 * Activity is that person's own.
 */
export async function botsOnReset(
  queryClient: QueryClient,
  target: ResetTarget,
): Promise<string[]> {
  const split = target.computer.indexOf(":");
  const kind = target.computer.slice(0, split);
  const id = target.computer.slice(split + 1);
  if (split === -1 || !id) return target.botId ? [target.botId] : [];
  if (kind === "bot") return [target.botId ?? id];
  if (kind !== "person") return [];
  const me = await queryClient
    .ensureQueryData(currentUserQueryOptions())
    .then((user) => user?.id)
    .catch(() => undefined);
  // Not knowing who is signed in, forget too much rather than show what ran on a deleted machine.
  if (me !== undefined && me !== id) return [];
  if (target.botId) return [target.botId];
  const lists = await Promise.all(
    [false, true].map((hidden) =>
      queryClient
        .ensureQueryData(agentListQueryOptions(hidden))
        .catch((): AgentProfile[] => []),
    ),
  );
  return lists
    .flat()
    .filter((bot) => !(bot.isolated && bot.isolationActive))
    .map((bot) => bot.id);
}

/**
 * An administrator stopping, resetting or updating one computer from the list.
 *
 * Named by whose computer it is, not by a Bot: the computer on the list is somebody else's, and the
 * Bot routes act on the asker's own. `botId` names one seat on a shared computer.
 *
 * DONE WHEN THE SERVER SAYS SO, AND DRAWN FROM WHAT IT SAID. The row says "Working…" from the press
 * until the server answers, never stopped or updated before. A stop's answer is the computer stopped,
 * so its row reads as not running at once; an update's is the computer on the new image, so its
 * row stops offering one. Neither waits for the list to be read again, which still happens behind
 * the screen: a row used to stay "Working…" a second round trip, for every page of the list.
 *
 * A reset's answer says only that the profile went. Whether the computer runs after it is the
 * server's to say and not in the answer, so a reset waits for the list alone to be read again, and
 * reads everything else behind the screen.
 */
export function setComputerStateMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: computerStateMutationKey,
    mutationFn: async (variables: {
      computer: string;
      botId?: string;
      action: ComputerAction;
    }) => {
      const act = {
        stop: stopComputer,
        reset: resetComputer,
        update: updateComputer,
      }[variables.action];
      await act(
        organizationId(),
        {
          computer: variables.computer,
          ...(variables.botId ? { botId: variables.botId } : {}),
        },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: `The computer could not be ${PAST[variables.action]}.` },
      );
    },
    /** A reset deletes the profile those commands ran on; a stop keeps it, so only reset forgets. */
    onSuccess: async (_result, variables) => {
      // A read of the list already on its way would draw the computer as it was.
      await queryClient.cancelQueries({ queryKey: computerKeys.fleet() });
      if (variables.action === "stop")
        onTheList(queryClient, variables, (row) => ({
          ...row,
          running: false,
          startedAt: null,
        }));
      if (variables.action === "update")
        onTheList(queryClient, variables, (row) => ({
          ...row,
          updateAvailable: false,
        }));
      if (variables.action !== "reset") return refreshComputers(queryClient);
      for (const bot of await botsOnReset(queryClient, variables))
        clearActivity(bot);
      // A reset signs every Bot on the computer out of everything, and the server empties their lists.
      inBackground(
        queryClient.invalidateQueries({
          queryKey: [...botBrowserKeys.all, "sign-ins"],
        }),
      );
      inBackground(
        queryClient.invalidateQueries({
          queryKey: computerKeys.all,
          predicate: (query) => query.queryKey[1] !== "fleet",
        }),
      );
      return queryClient.invalidateQueries({ queryKey: computerKeys.fleet() });
    },
  });
}

/**
 * Restore the computer this Bot runs on from one of its saved copies.
 *
 * Only when a person asks, and only the copy they chose. The server answers at once with the restore
 * running; the copies' read then follows it until it ends. `computer` names another person's
 * computer, which only an admin may do; absent, it is the caller's own.
 */
export function restoreComputerMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      botId: string;
      snapshotId: string;
      computer?: string;
    }): Promise<ComputerRestoreRun> =>
      restoreComputer(
        organizationId(),
        variables.botId,
        {
          snapshotId: variables.snapshotId,
          ...(variables.computer ? { computer: variables.computer } : {}),
        },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't restore this computer. Try again in a moment." },
      ),
    /*
     * The answer is the restore running: on the copies' read at once, which then follows it until it
     * ends (`workspaceSnapshotsQueryOptions`), so the dialog closes on the server's answer.
     */
    onSuccess: (run, variables) => {
      queryClient.setQueryData<ComputerSnapshots>(
        computerKeys.snapshots(variables.botId, variables.computer),
        (copies) => copies && { ...copies, restore: run },
      );
      refreshComputers(queryClient);
    },
  });
}

/**
 * A restore ended: the computer was stopped and started again, so what the screens know about it
 * (whether it runs, since when) is out of date.
 */
export function restoreSettled(queryClient: QueryClient, botId: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: computerKeys.status(botId) }),
    queryClient.invalidateQueries({ queryKey: computerKeys.fleet() }),
  ]);
}

/**
 * Pause or resume this Bot's use of the person's own computer (`pauseComputer`, `resumeComputer`):
 * Computer settings' Pause computer and, while it is paused, Resume computer. Paused, its browser
 * closes and nothing starts, wakes or acts on it for this Bot and person; resuming never starts it.
 * The server answers with the computer's status, paused or not, which the status read takes at once.
 * A refusal (others share the computer, or it is in use) is thrown with the server's own sentence,
 * which the page says.
 */
export function pauseComputerMutationOptions(
  queryClient: QueryClient,
  pause: boolean,
) {
  return mutationOptions({
    mutationKey: [...computerKeys.all, pause ? "pause" : "resume"] as const,
    mutationFn: (botId: string) =>
      (pause ? pauseComputer : resumeComputer)(
        organizationId(),
        botId,
        { "Idempotency-Key": idempotencyKey() },
        {
          fallback: pause
            ? "The computer could not be paused."
            : "The computer could not be resumed.",
        },
      ),
    onSuccess: (answer, botId) => {
      queryClient.setQueryData<ComputerStatus>(
        computerKeys.status(botId),
        answer,
      );
      return queryClient.invalidateQueries({
        queryKey: computerKeys.status(botId),
      });
    },
  });
}

/**
 * A rule written from a sentence in plain English, recorded with the save that adds it: the trail
 * keeps what the admin asked for beside the rule that was enforced.
 */
export type PolicyAuthoring = { source: "english"; text: string };

/**
 * One change to the boundaries, and only that: the mode alone, or one rule added, changed or
 * removed. Never the whole boundary.
 *
 * A screen that sent the mode and every rule as it had read them (the PUT, which released apps
 * still use) wrote that copy back over whatever another admin, another tab or a Bot saved since:
 * switching Trial mode dropped a rule added a minute ago. Each change names only what the admin
 * did, and the server applies it to the boundary in force when it lands, as Cloudflare's ruleset
 * rules, Okta's policy rules and Google's sub-resources are changed one at a time.
 */
export type BoundaryChange =
  | { kind: "mode"; mode: BoundaryMode }
  | { kind: "add"; rule: BoundaryRuleNew }
  | { kind: "change"; ruleId: string; change: BoundaryRuleChange }
  | { kind: "remove"; ruleId: string };

function sendChange(change: BoundaryChange): Promise<ActionPolicy> {
  const once = { "Idempotency-Key": idempotencyKey() };
  const failed = { fallback: "The boundary could not be saved." };
  switch (change.kind) {
    case "mode":
      return updateBoundaries(
        organizationId(),
        { mode: change.mode },
        once,
        failed,
      );
    case "add":
      return addBoundaryRule(organizationId(), change.rule, once, failed);
    case "change":
      return updateBoundaryRule(
        organizationId(),
        change.ruleId,
        change.change,
        once,
        failed,
      );
    case "remove":
      return deleteBoundaryRule(organizationId(), change.ruleId, once, failed);
  }
}

export function saveActionPolicyMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: sendChange,
    // The answer is the boundary as saved: drawn at once, everything else read again behind it.
    onSuccess: (policy) => {
      queryClient.setQueryData(computerKeys.policy(), policy);
      refreshComputers(queryClient);
    },
    // A rule another admin removed meanwhile: the screens read the boundary again and say so.
    onError: () =>
      void queryClient.invalidateQueries({ queryKey: computerKeys.policy() }),
  });
}
