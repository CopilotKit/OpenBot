/**
 * The Chief of Staff's Proactivity 2 writes, made by hand. DRAFT, as ./proactivity-contracts.ts says: S5's morning
 * brief and apps, until `api/openapi/chief-of-staff.yaml` has them and they move to the generated client, as the Tasks
 * list, event wake-ups and the activity log have.
 */
import { ME, ORGANIZATION_ID } from "./api";
import { apiRequest } from "./api/request";

const base = `/api/v2/organizations/${encodeURIComponent(ORGANIZATION_ID)}`;
const me = `${base}/people/${ME}`;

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
