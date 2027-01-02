/**
 * Every place that says when a Chief of Staff looks by default says the one default: a morning brief at 8:00
 * the person's time on weekdays, then every 4 hours (shared/chief-of-staff-schedule.ts).
 *
 * FOUND IN PROACTIVITY 2 (10 Dec 2026): the default moved from every hour, and the Chief of Staff's page still
 * said "every hour or on the schedule you choose", with Every hour shown first in its picker, because each place
 * wrote the default out by hand. Red before the page, the phone, the docs and the API read it from the shared
 * module; green after. The server's own guides and Bot tools are held to the same rule in the backend's
 * tests, with the same `wrongDefaultClaims`.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { checksWords } from "../../mobile/src/checks-words";
import {
  DEFAULT_SCHEDULE_MINUTES,
  SCHEDULES,
} from "../../mobile/src/proactivity";
import {
  CHIEF_OF_STAFF_DEFAULT,
  CHIEF_OF_STAFF_DEFAULT_WORDS,
  CHIEF_OF_STAFF_SCHEDULES,
  CHIEF_OF_STAFF_WHAT_IT_IS,
  scheduleChoiceLabel,
} from "../chief-of-staff-schedule";
import { wrongDefaultClaims } from "../chief-of-staff-schedule-claims";
import { CHECKS_WORDS } from "../inbox-words";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** Every file under `path`, or `path` itself. */
function filesUnder(path: string): string[] {
  const full = join(root, path);
  if (!statSync(full).isDirectory()) return [path];
  return readdirSync(full).flatMap((name) => filesUnder(join(path, name)));
}

/** Everywhere the Chief of Staff's timing is said to a person, or to a Bot or a client that reads the API. */
const SURFACES = [
  "app/src/components/chief-of-staff",
  "app/src/components/checks-across-bots",
  "app/src/lib/chief-of-staff",
  "app/src/components/settings-tools/manage-chief-of-staff-card.tsx",
  // Settings' Proactivity row and where what proactivity found is sent (found on the test box:
  // "at most once an hour" there, every 4 hours on Schedule).
  "app/src/components/settings/check-ins.tsx",
  "app/src/components/settings/update-routing.tsx",
  "app/src/components/bot-profile/attention.tsx",
  "app/src/components/proactivity",
  "docs/routines.md",
  "mobile/app/notification-settings.tsx",
  "api/openapi/notifications.yaml",
  "mobile/src/proactivity.ts",
  "mobile/src/checks-words.ts",
  "mobile/src/old-design-words.ts",
  "mobile/src/chief-of-staff.tsx",
  "mobile/app/chief-of-staff.tsx",
  "mobile/app/chief-of-staff-instructions.tsx",
  "docs/proactivity.md",
  "docs/README.md",
  "api/openapi/chief-of-staff.yaml",
  "api/openapi/tasks.yaml",
  "api/openapi/proactivity-activity.yaml",
].flatMap(filesUnder);

describe("the Chief of Staff's default timing", () => {
  test("is a morning brief at 8:00 on weekdays, then every 4 hours, in numbers and in words", () => {
    expect(CHIEF_OF_STAFF_DEFAULT).toEqual({
      briefTime: "08:00",
      briefWeekdays: [1, 2, 3, 4, 5],
      intervalMinutes: 240,
    });
    expect(CHIEF_OF_STAFF_DEFAULT_WORDS).toBe(
      "a morning brief at 8:00 your time on weekdays, then every 4 hours",
    );
    expect(CHIEF_OF_STAFF_WHAT_IT_IS).toContain(CHIEF_OF_STAFF_DEFAULT_WORDS);
    // A picker's list marks the default, and only the default.
    expect(
      CHIEF_OF_STAFF_SCHEDULES.map((schedule) =>
        scheduleChoiceLabel(schedule.minutes),
      ),
    ).toEqual([
      "Every hour",
      "Every 4 hours (default)",
      "Twice a day",
      "Once a day",
    ]);
  });

  test("the rule finds a claim of another default, and leaves choices and history alone", () => {
    for (const wrong of [
      // The Chief of Staff's page, before this.
      "One Bot that hears from all your Bots and brings you what needs you, every hour or on the schedule you choose.",
      "Under **Schedule**, choose **How often it looks**: **Every hour** (the default), **Every 4 hours**.",
      "How often it runs, in minutes. Left out, every hour.",
      "On its schedule, every hour unless you choose another, it looks.",
      "On by default, at 9:00 in the person's time zone, Monday to Friday.",
      // Settings' Proactivity row, and a Bot tool, on the test box: a cadence of their own.
      "On. Your Bots check what they can read and tell you when something needs you, at most once an hour.",
      "What your Bots' proactivity found, at most once an hour, every Bot in one message.",
      '"apps, and brings them what needs them, every hour or on the",\\n"schedule they choose."',
      "how often it looks, in minutes: 60 (every hour, the default), 240 (every 4 hours).",
    ])
      expect({ wrong, claims: wrongDefaultClaims(wrong).length }).toEqual({
        wrong,
        claims: 1,
      });
    for (const right of [
      CHIEF_OF_STAFF_WHAT_IT_IS,
      "Under **Schedule**, choose **How often it looks**: **Every 4 hours** (the default), **Every hour**, **Twice a day** or **Once a day**.",
      "How often it runs, in minutes. Left out, every 4 hours.",
      "`intervalMinutes` says it (60 every hour, 240 every 4 hours, 720 twice a day, 1440 once a day).",
      "A server from before Proactivity 2 makes it every hour when none is sent.",
      "On by default, at 8:00 in the person's time zone, Monday to Friday.",
      "The local time it briefs at, 24-hour HH:MM. 08:00 unless the person chose otherwise.",
    ])
      expect({ right, claims: wrongDefaultClaims(right) }).toEqual({
        right,
        claims: [],
      });
  });

  test("no page, phone screen, doc or API description names another default", () => {
    expect(SURFACES.length).toBeGreaterThan(12);
    const wrong = SURFACES.flatMap((path) =>
      wrongDefaultClaims(read(path)).map((claim) => `${path}: ${claim}`),
    );
    expect(wrong).toEqual([]);
  });

  test("the docs say the default where they say what checks across Bots are and do", () => {
    const docs = read("docs/proactivity.md").replace(/\s+/g, " ");
    const intro = docs.slice(0, docs.indexOf("## "));
    expect(intro).toContain(CHIEF_OF_STAFF_DEFAULT_WORDS);
    const does = docs.slice(docs.indexOf("### What checks across Bots do"));
    expect(does.slice(0, 400)).toContain(CHIEF_OF_STAFF_DEFAULT_WORDS);
    expect(read("docs/README.md").replace(/\s+/g, " ")).toContain(
      CHIEF_OF_STAFF_DEFAULT_WORDS,
    );
    const label = scheduleChoiceLabel(
      CHIEF_OF_STAFF_DEFAULT.intervalMinutes,
    ).replace(" (default)", "");
    expect(docs).toContain(`**${label}** (the default)`);
  });

  test("the web app and the phone read the default from the shared module, not a copy of their own", async () => {
    // The Chief of Staff's Schedule screen, where its schedule is picked, says the default.
    expect(
      read("app/src/components/chief-of-staff/schedule-screen.tsx"),
    ).toContain("CHIEF_OF_STAFF_DEFAULT_WORDS");
    expect(read("app/src/lib/chief-of-staff/mutations.ts")).toContain(
      "DEFAULT_SCHEDULE_MINUTES = CHIEF_OF_STAFF_DEFAULT.intervalMinutes",
    );
    expect(read("app/src/components/chief-of-staff/schedule.tsx")).toContain(
      "scheduleChoiceLabel(interval.minutes)",
    );
    const phone = await import("../../mobile/src/shared-copy/tool-name.js");
    expect(phone.CHIEF_OF_STAFF_DEFAULT).toEqual(CHIEF_OF_STAFF_DEFAULT);
    expect(phone.CHIEF_OF_STAFF_WHAT_IT_IS).toBe(CHIEF_OF_STAFF_WHAT_IT_IS);
    expect(phone.CHIEF_OF_STAFF_SCHEDULES).toEqual(CHIEF_OF_STAFF_SCHEDULES);
    // The old design states the default in its introduction. Checks across Bots puts it in its picker.
    expect(checksWords(false).whatItIs).toBe(CHIEF_OF_STAFF_WHAT_IT_IS);
    expect(checksWords(true).whatItIs).not.toBe(CHIEF_OF_STAFF_WHAT_IT_IS);
    expect(checksWords(true).onSchedule).toBe(CHECKS_WORDS.onSchedule);
    // A copied 240 would agree today, then drift the next time the shared default changes.
    expect(read("mobile/src/proactivity.ts")).toContain(
      "DEFAULT_SCHEDULE_MINUTES = CHIEF_OF_STAFF_DEFAULT.intervalMinutes",
    );
    expect(DEFAULT_SCHEDULE_MINUTES).toBe(
      CHIEF_OF_STAFF_DEFAULT.intervalMinutes,
    );
    expect(SCHEDULES).toBe(phone.CHIEF_OF_STAFF_SCHEDULES);
    expect(phone.scheduleChoiceLabel(DEFAULT_SCHEDULE_MINUTES)).toBe(
      scheduleChoiceLabel(CHIEF_OF_STAFF_DEFAULT.intervalMinutes),
    );
    expect(read("mobile/src/chief-of-staff.tsx")).toContain(
      "scheduleChoiceLabel(schedule.minutes)",
    );
  });

  test("the API's morning brief example and the Chief of Staff's schedule say the default", () => {
    const tasks = read("api/openapi/tasks.yaml");
    expect(tasks).toContain(`time: '${CHIEF_OF_STAFF_DEFAULT.briefTime}'`);
    expect(tasks).toContain(
      `weekdays: [${CHIEF_OF_STAFF_DEFAULT.briefWeekdays.join(", ")}]`,
    );
    expect(
      read("api/openapi/chief-of-staff.yaml").replace(/\s+/g, " "),
    ).toContain("Left out, every 4 hours");
  });
});
