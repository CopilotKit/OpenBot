/**
 * What Proactivity 2 adds to the API, as the phone reads it, in one place.
 *
 * DRAFT: built against the build doc's contracts before they land in `proactivity-2`
 * (https://app.notion.com/p/4323aa381852813b8ce5f6fc9bd5ff76, "Contracts"). Each one is owned by another slice:
 *
 * - S4, `api/openapi/tasks.yaml`: the merged Tasks list, each entry with its state and speed (now | today).
 * - S3, `api/openapi/proactivity-events.yaml`: the app events a check wakes on, each with its plain-words condition.
 * - S6, `api/openapi/proactivity-activity.yaml`: every look, with what woke it, what it read, its outcome and its cost.
 * - S5, `api/openapi/chief-of-staff.yaml`: the Chief of Staff's morning brief and the person's apps it reads.
 *
 * This file reads each answer, as a tolerant reader: a field missing or of a type it doesn't expect drops that one
 * entry or takes its default, never the screen. The calls themselves are in ./proactivity-reads.ts. When each lands,
 * the call moves to the generated client (`src/api/generated`) and the type to the generated model; the screens read
 * only what these two files export, so nothing else changes. Until then each is asked only where the server's
 * `deployment` answer offers it (docs/api-and-migrations.md, rule 9), so a server that has none of it is never asked,
 * and a field a server leaves out leaves its section off. Imports nothing that needs a phone, so the tests read it.
 */
import type { ServerEntry } from "./task-list";

/** What `deployment` says of Proactivity 2. Each is absent from a server older than it, which offers none of it. */
export type ProactivityOffers = {
  /** S4: the merged Tasks list. */
  taskList?: boolean;
  /** S3: events that wake a check. */
  proactivityEvents?: boolean;
  /** S6: the activity log. */
  proactivityActivity?: boolean;
};

/** Whether the server offers one of them: only a `true` it said. */
export function offers(
  deployment: unknown,
  what: keyof ProactivityOffers,
): boolean {
  return (
    Boolean(deployment) &&
    typeof deployment === "object" &&
    (deployment as Record<string, unknown>)[what] === true
  );
}

/** S4: the merged Tasks list, in the server's order. */
export function taskListOf(answer: unknown): ServerEntry[] {
  const entries = (answer as { entries?: unknown } | null)?.entries;
  return Array.isArray(entries)
    ? (entries as unknown[]).filter(isServerEntry)
    : [];
}

function isServerEntry(value: unknown): value is ServerEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.kind === "string" &&
    typeof entry.id === "string" &&
    typeof entry.state === "string"
  );
}

/** S3: one app event a check wakes on, and the words it must match, if any. */
export type WakeEvent = {
  id: string;
  /** The app, in its own name: "Gmail". */
  app: string;
  /** The event, in plain words: "An email arrives". */
  event: string;
  /** The person's condition, or empty for every such event. */
  condition: string;
  enabled: boolean;
};

/** S3: the events a check wakes on. */
export function wakeEventsOf(answer: unknown): WakeEvent[] {
  const events = (answer as { events?: unknown } | null)?.events;
  return Array.isArray(events)
    ? (events as unknown[]).flatMap((value) => {
        if (!value || typeof value !== "object") return [];
        const one = value as Record<string, unknown>;
        if (typeof one.id !== "string") return [];
        return [
          {
            id: one.id,
            app: typeof one.app === "string" ? one.app : "",
            event: typeof one.event === "string" ? one.event : "",
            condition: typeof one.condition === "string" ? one.condition : "",
            enabled: one.enabled !== false,
          },
        ];
      })
    : [];
}

/** "Gmail: An email arrives · only if it's a customer complaint", as the web app's row says it. */
export function wakeEventLine(event: WakeEvent): {
  title: string;
  description: string;
} {
  const title = [event.app, event.event].filter(Boolean).join(": ");
  const condition = event.condition.trim();
  return {
    title: title || "An app event",
    description: [
      condition ? `Only if ${lowerFirst(condition)}` : "Every time",
      event.enabled ? null : "Off",
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

const lowerFirst = (text: string) =>
  text ? text[0]?.toLowerCase() + text.slice(1) : text;

/** S6: one look a Bot or the Chief of Staff made. */
export type Look = {
  id: string;
  botId: string;
  at: string;
  /** What woke it: schedule, brief, event, report, look_now, in_flight. Open: one the phone doesn't know is "other". */
  wokeBy: string;
  /** The event that woke it, in plain words, when one did. */
  wokeByLabel?: string;
  /** quiet, raised, held_back, skipped, failed. Open. */
  outcome: string;
  raised: number;
  /** Why it was skipped or failed, in the server's words. */
  why?: string;
  /** What it cost, in looks: 0 for one that was skipped or folded into a round. */
  cost: number;
  /** What it read: each app and how many things. */
  reads: { app: string; count: number }[];
};

/** S6: a Bot's recent looks, newest first. */
export function looksOf(answer: unknown, botId: string): Look[] {
  const looks = (answer as { looks?: unknown } | null)?.looks;
  return Array.isArray(looks)
    ? (looks as unknown[]).flatMap((value) => {
        if (!value || typeof value !== "object") return [];
        const one = value as Record<string, unknown>;
        if (typeof one.id !== "string" || typeof one.at !== "string") return [];
        const reads = Array.isArray(one.reads)
          ? (one.reads as unknown[]).flatMap((read) => {
              if (!read || typeof read !== "object") return [];
              const r = read as Record<string, unknown>;
              return typeof r.app === "string" && typeof r.count === "number"
                ? [{ app: r.app, count: r.count }]
                : [];
            })
          : [];
        return [
          {
            id: one.id,
            botId: typeof one.botId === "string" ? one.botId : botId,
            at: one.at,
            wokeBy: typeof one.wokeBy === "string" ? one.wokeBy : "other",
            wokeByLabel:
              typeof one.wokeByLabel === "string" ? one.wokeByLabel : undefined,
            outcome: typeof one.outcome === "string" ? one.outcome : "other",
            raised: typeof one.raised === "number" ? one.raised : 0,
            why: typeof one.why === "string" ? one.why : undefined,
            cost: typeof one.cost === "number" ? one.cost : 0,
            reads,
          },
        ];
      })
    : [];
}

/** What woke a look, in a phrase. An event says which. */
export function wokeByWords(look: Pick<Look, "wokeBy" | "wokeByLabel">) {
  switch (look.wokeBy) {
    case "schedule":
      return "On its schedule";
    case "brief":
      return "Morning brief";
    case "event":
      return look.wokeByLabel ? `Event: ${look.wokeByLabel}` : "An app event";
    case "report":
      return "A Bot's report";
    case "look_now":
      return "Look now";
    case "in_flight":
      return look.wokeByLabel ?? "Something in flight";
    default:
      return look.wokeByLabel ?? "Woken";
  }
}

/** How a look came out, and what it cost: "Raised 2 · Read Gmail 14, Slack 3 · 1 look". */
export function lookLine(look: Look): string {
  const outcome =
    look.outcome === "quiet"
      ? "Nothing needed you"
      : look.outcome === "raised"
        ? `Raised ${look.raised}`
        : look.outcome === "held_back"
          ? "Held back"
          : look.outcome === "skipped"
            ? look.why
              ? `Skipped: ${look.why}`
              : "Skipped"
            : look.outcome === "failed"
              ? look.why
                ? `Couldn't finish: ${look.why}`
                : "Couldn't finish"
              : "Looked";
  const read = look.reads.length
    ? `Read ${look.reads.map((one) => `${one.app} ${one.count}`).join(", ")}`
    : null;
  const cost =
    look.cost === 0
      ? "No cost"
      : look.cost === 1
        ? "1 look"
        : `${look.cost} looks`;
  return [outcome, read, cost].filter(Boolean).join(" · ");
}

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
