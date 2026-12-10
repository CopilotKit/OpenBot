/**
 * What Proactivity 2 adds to the API, the calls themselves. DRAFT, as ./proactivity-contracts.ts says, which reads each
 * answer: S4's merged Tasks list, S3's events, S6's looks, and S5's morning brief and apps.
 */
import { ME, ORGANIZATION_ID } from "./api";
import { apiRequest } from "./api/request";
import {
  type Look,
  looksOf,
  taskListOf,
  type WakeEvent,
  wakeEventsOf,
} from "./proactivity-contracts";
import type { ServerEntry } from "./task-list";

const base = `/api/v2/organizations/${encodeURIComponent(ORGANIZATION_ID)}`;
const me = `${base}/people/${ME}`;

/** S4: the merged Tasks list, in the server's order. */
export async function readTaskList(): Promise<ServerEntry[]> {
  return taskListOf(await apiRequest<unknown>(`${me}/task-list`));
}

/** S3: the events a check wakes on. */
export async function readWakeEvents(checkInId: string): Promise<WakeEvent[]> {
  return wakeEventsOf(
    await apiRequest<unknown>(
      `${base}/check-ins/${encodeURIComponent(checkInId)}/events`,
    ),
  );
}

/** S6: a Bot's recent looks, newest first. */
export async function readLooks(botId: string): Promise<Look[]> {
  return looksOf(
    await apiRequest<unknown>(
      `${me}/proactivity-activity?${new URLSearchParams({ botId, limit: "20" })}`,
    ),
    botId,
  );
}

/** S5: switch the morning brief on or off. */
export function updateMorningBrief(enabled: boolean): Promise<unknown> {
  return apiRequest(`${me}/chief-of-staff/morning-brief`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
}

/** S5: switch one of the person's apps on or off for the Chief of Staff. */
export function updateChiefOfStaffApp(
  appId: string,
  enabled: boolean,
): Promise<unknown> {
  return apiRequest(`${me}/chief-of-staff/apps`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ apps: [{ id: appId, enabled }] }),
  });
}
