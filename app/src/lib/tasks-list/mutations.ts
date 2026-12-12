import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import type {
  MorningBriefSettings,
  TaskListEntry,
  UpdateMorningBriefSettingsRequest,
} from "@/lib/api/generated/model";
import {
  answerPausedRun,
  keepTaskOpen,
  updateMorningBriefSettings,
} from "@/lib/api/generated/tasks/tasks";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { chiefOfStaffKeys } from "@/lib/chief-of-staff/queries";
import { ClientError } from "@/lib/client";
import type { PauseChoice } from "@/lib/copilot/run-paused";
import { inBackground } from "@/lib/in-background";
import { proactiveKeys } from "@/lib/proactive";
import { taskKeys } from "@/lib/tasks/queries";
import { knownChoice } from "./paused-run";
import { tasksListKeys } from "./queries";

/** A fresh key for each write a person asks for. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/**
 * Turn the morning brief on or off, or move its time. Only the fields sent change. The answer is the
 * settings as saved, with when it next comes.
 */
export const updateMorningBriefMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (
      change: UpdateMorningBriefSettingsRequest,
    ): Promise<MorningBriefSettings> =>
      updateMorningBriefSettings(organizationId(), "me", change, once(), {
        fallback: "Couldn't change your morning brief. Try again.",
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData(tasksListKeys.briefSettings, saved);
    },
  });

/**
 * Say a task isn't finished, when a Bot said it looks done: it stays on the list where it was. The
 * answer is its entry as it stands now.
 */
export const keepTaskOpenMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (taskId: string): Promise<TaskListEntry> =>
      keepTaskOpen(organizationId(), taskId, once(), {
        fallback: "Couldn't keep this task open. Try again.",
      }),
    onSuccess: () =>
      inBackground(
        queryClient.invalidateQueries({ queryKey: tasksListKeys.all }),
        queryClient.invalidateQueries({ queryKey: taskKeys.list }),
      ),
  });

/**
 * Where a paused run stands after the person answered it.
 * - `taken`: their answer is the one; the run carries on, or wraps up, on the server.
 * - `before`: it was answered already (on its card in the conversation, from Slack or Teams, or here
 *   in another window), with how when that was a choice. Nothing changed.
 * - `gone`: what it was for (its Bot, its check, routine or goal, its conversation) was deleted, so it
 *   can't carry on. The wait is closed.
 * Each is an answer, never a failure: the row says which and leaves the list on its next read.
 */
export type PausedRunOutcome =
  | { kind: "taken"; choice: PauseChoice; conversationId: string | null }
  | { kind: "before"; choice: PauseChoice | null }
  | { kind: "gone" };

/**
 * Keep going or Stop here, for a run nobody was watching that paused at its limit, answered from the
 * Tasks list (answerPausedRun). Everything that shows the wait is read again whatever the outcome:
 * the Tasks list and its counts, the Bots' attention and Activity, and a check's last run.
 */
export const answerPausedRunMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async ({
      id,
      choice,
    }: {
      id: string;
      choice: PauseChoice;
    }): Promise<PausedRunOutcome> => {
      try {
        const answer = await answerPausedRun(
          organizationId(),
          id,
          { choice },
          once(),
          { fallback: "Couldn't send your answer. Try again." },
        );
        return {
          kind: "taken",
          choice: knownChoice(answer.choice) ?? choice,
          conversationId: answer.conversationId,
        };
      } catch (error) {
        if (error instanceof ClientError) {
          if (error.status === 409 && error.code === "PAUSED_RUN_ANSWERED")
            return {
              kind: "before",
              choice: knownChoice(error.body?.choice) ?? null,
            };
          if (error.status === 410) return { kind: "gone" };
        }
        throw error;
      }
    },
    onSuccess: () =>
      inBackground(
        queryClient.invalidateQueries({ queryKey: tasksListKeys.all }),
        queryClient.invalidateQueries({ queryKey: botLifecycleKeys.all }),
        queryClient.invalidateQueries({ queryKey: chiefOfStaffKeys.all }),
        queryClient.invalidateQueries({ queryKey: proactiveKeys.settings }),
      ),
  });
