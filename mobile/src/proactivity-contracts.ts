/**
 * What Proactivity 2 adds to the Chief of Staff's API, as the phone reads it, before its spec lands.
 *
 * DRAFT: built against the build doc's contract (https://app.notion.com/p/4323aa381852813b8ce5f6fc9bd5ff76,
 * "Contracts") for S5's additions to `api/openapi/chief-of-staff.yaml`: the morning brief and the person's apps it
 * reads. The other Proactivity 2 contracts have landed and are read through the generated client: the Tasks list
 * (listTaskListEntries), event wake-ups (listEventWakeUps) and the activity log (listProactivityActivity), in
 * ./queries.ts, with their words in ./proactivity.ts.
 *
 * This file reads the Chief of Staff's answer as a tolerant reader: a field missing or of a type it doesn't expect
 * leaves its section off, never the screen. The writes are in ./proactivity-reads.ts. When S5's spec lands, they move to
 * the generated client (`src/api/generated`) and the types to the generated model. Imports nothing that needs a phone,
 * so the tests read it.
 */

/** S5: the Chief of Staff's morning brief, as `getChiefOfStaff` answers it. Absent from a server before it. */
export type MorningBrief = { enabled: boolean; time: string };
/** S5: one of the person's apps the Chief of Staff can read, each switchable. */
export type ChiefOfStaffApp = { id: string; name: string; enabled: boolean };

/** The morning brief from a Chief of Staff answer, or null where the server says nothing of it. */
export function morningBriefOf(chiefOfStaff: unknown): MorningBrief | null {
  if (!chiefOfStaff || typeof chiefOfStaff !== "object") return null;
  const brief = (chiefOfStaff as Record<string, unknown>).morningBrief;
  if (!brief || typeof brief !== "object") return null;
  const value = brief as Record<string, unknown>;
  if (typeof value.enabled !== "boolean") return null;
  return {
    enabled: value.enabled,
    time: typeof value.time === "string" ? value.time : "08:00",
  };
}

/** The apps from a Chief of Staff answer, or null where the server says nothing of them. */
export function appsOf(chiefOfStaff: unknown): ChiefOfStaffApp[] | null {
  if (!chiefOfStaff || typeof chiefOfStaff !== "object") return null;
  const apps = (chiefOfStaff as Record<string, unknown>).apps;
  if (!Array.isArray(apps)) return null;
  return (apps as unknown[]).flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const one = value as Record<string, unknown>;
    return typeof one.id === "string" && typeof one.enabled === "boolean"
      ? [
          {
            id: one.id,
            name: typeof one.name === "string" ? one.name : one.id,
            enabled: one.enabled,
          },
        ]
      : [];
  });
}

/** "8:00 on weekdays": the brief's time as the person's clock reads it. */
export function briefLine(brief: MorningBrief): string {
  const [hours, minutes] = brief.time.split(":").map(Number);
  if (hours === undefined || Number.isNaN(hours)) return "On weekdays";
  const at = new Date(2026, 0, 5, hours, minutes || 0);
  const time = at.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return `${time} on weekdays`;
}
