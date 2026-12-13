/**
 * WHEN A CHIEF OF STAFF LOOKS, UNLESS THE PERSON CHOSE OTHERWISE: one place, read by every surface that
 * says it.
 *
 * A morning brief at 8:00 in the person's own time zone, Monday to Friday, as the workday's first look,
 * then every 4 hours, as Claude's Duet looks a few times a day (David, 9 Dec 2026; it replaced every
 * hour). The web app's page and setup, OpenBot Mobile (through mobile/src/shared-copy), the docs, the
 * server's own default, its how_do_i guides and its Bot tools all say it from here, so a change to the
 * default changes every one of them. shared/tests/chief-of-staff-schedule.test.ts fails when one of
 * them names another default.
 */

/** ISO weekdays, Monday 1 to Sunday 7, as the morning brief's settings send them. */
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const CHIEF_OF_STAFF_DEFAULT = {
  /** The morning brief's local time, 24-hour HH:MM. */
  briefTime: "08:00",
  /** The days it briefs on. */
  briefWeekdays: [1, 2, 3, 4, 5] as readonly IsoWeekday[],
  /** How often it looks after the brief, in minutes. */
  intervalMinutes: 240,
} as const;

/** The four schedules a person can pick, in minutes, with their words, as every picker offers them. */
export const CHIEF_OF_STAFF_SCHEDULES = [
  { minutes: 60, label: "Every hour" },
  { minutes: 240, label: "Every 4 hours" },
  { minutes: 720, label: "Twice a day" },
  { minutes: 1440, label: "Once a day" },
] as const;

/** "every 4 hours", "twice a day": a schedule inside a sentence. */
export function scheduleWords(minutes: number): string {
  const known = CHIEF_OF_STAFF_SCHEDULES.find(
    (schedule) => schedule.minutes === minutes,
  );
  if (known) return known.label.toLowerCase();
  if (minutes % 60 === 0) return `every ${minutes / 60} hours`;
  return `every ${minutes} minutes`;
}

/** "8:00" from "08:00". */
function clockWords(time: string): string {
  const [hours = "0", minutes = "00"] = time.split(":");
  return `${Number(hours)}:${minutes}`;
}

const DAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

/** "on weekdays", "every day", or the days by name. */
export function daysWords(weekdays: readonly IsoWeekday[]): string {
  const days = [...weekdays].sort().join(",");
  if (days === "1,2,3,4,5") return "on weekdays";
  if (days === "1,2,3,4,5,6,7") return "every day";
  return `on ${weekdays.map((day) => DAY_NAMES[day - 1]).join(", ")}`;
}

/** "a morning brief at 8:00 your time on weekdays, then every 4 hours": the default, in words. */
export const CHIEF_OF_STAFF_DEFAULT_WORDS = `a morning brief at ${clockWords(
  CHIEF_OF_STAFF_DEFAULT.briefTime,
)} your time ${daysWords(CHIEF_OF_STAFF_DEFAULT.briefWeekdays)}, then ${scheduleWords(
  CHIEF_OF_STAFF_DEFAULT.intervalMinutes,
)}`;

/** What a Chief of Staff is, as its page and set-up say it, on the web and on the phone. */
export const CHIEF_OF_STAFF_WHAT_IT_IS = `One Bot that hears from all your Bots and brings you what needs you: ${CHIEF_OF_STAFF_DEFAULT_WORDS}, or on the schedule you choose.`;

/** A schedule's words in a picker's list, with the default marked: "Every 4 hours (default)". */
export function scheduleChoiceLabel(minutes: number): string {
  const label =
    CHIEF_OF_STAFF_SCHEDULES.find((schedule) => schedule.minutes === minutes)
      ?.label ?? `Every ${minutes} minutes`;
  return minutes === CHIEF_OF_STAFF_DEFAULT.intervalMinutes
    ? `${label} (default)`
    : label;
}
