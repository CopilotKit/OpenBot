/**
 * THE PERSON'S STOP OF A JOB, ON THE PHONE, as the web app's (app/src/lib/tasks/mutations.ts): the job reads stopped
 * here the moment Stop is pressed (../shared-copy/job-end.ts `stoppedByYouNow`), as the server reads it from when the
 * Stop lands, and is put back as it was if the server refuses it. So a job's subthread opened while the Stop is on its
 * way never says "{Bot} is driving" with the message box taken away. SEEN ON STAGING (1.5, on the web app, both Bot
 * kinds): it did, for 2 to 3 s after the Stop.
 */
import type { QueryClient } from "@tanstack/react-query";
import { ORGANIZATION_ID } from "./api";
import type { Task } from "./api/generated/model";
import { stopTask } from "./api/generated/tasks/tasks";
import { queries } from "./queries";
import { stoppedByYouNow } from "./shared-copy/job-end";

export async function stopTaskNow(
  client: QueryClient,
  taskId: string,
): Promise<void> {
  const key = queries.tasks().queryKey;
  await client.cancelQueries({ queryKey: key, exact: true });
  const before = client.getQueryData<Task[]>(key);
  const at = new Date().toISOString();
  client.setQueryData<Task[]>(key, (tasks) =>
    tasks?.map((task) => (task.id === taskId ? stoppedByYouNow(task, at) : task)),
  );
  try {
    await stopTask(ORGANIZATION_ID, taskId);
  } catch (error) {
    client.setQueryData(key, before);
    throw error;
  } finally {
    void client.invalidateQueries({ queryKey: key, exact: true });
  }
}
