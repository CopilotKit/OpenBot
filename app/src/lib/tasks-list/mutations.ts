import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import type {
  MorningBriefSettings,
  TaskListEntry,
  UpdateMorningBriefSettingsRequest,
} from "@/lib/api/generated/model";
import {
  keepTaskOpen,
  updateMorningBriefSettings,
} from "@/lib/api/generated/tasks/tasks";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { taskKeys } from "@/lib/tasks/queries";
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
