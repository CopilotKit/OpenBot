import { formatDateTime } from "@openbot/shared/time-text";
import type {
  SupportAccessDuration,
  SupportEndReason,
} from "@/lib/api/generated/model";

/**
 * The words of support access: Admin's screen, the banner a support session shows on every screen,
 * the screen it ends on, and the chat card for `manage_support_access`. One place, so the four say
 * the same thing the same way.
 */

export const SUPPORT_ACCESS_TITLE = "Support access";

/** What the page and its entry in Admin say it is for, in one sentence. */
export const SUPPORT_ACCESS_SENTENCE =
  "Let OpenBot by CopilotKit support into your organization for a set time to help set up Bots.";

/** What support can and can't do, said once wherever support access is turned on. */
export const SUPPORT_CAN =
  "Support can set up Bots, their models and who can use them. They can never read conversations, credentials or traces, and everything they do is on the audit trail.";

/**
 * The lengths an older app offered, and a Bot may still name, as a person reads them. A grant set to
 * end at a picked time says `until`, and reads by its end instead.
 */
const SUPPORT_DURATIONS: readonly {
  value: SupportAccessDuration;
  label: string;
}[] = [
  { value: "4h", label: "4 hours" },
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
];

/**
 * What the screen offers first: 24 hours from now, as Okta's support access lasts
 * (help.okta.com/en-us/content/topics/settings/settings-support-access.htm). The server holds the
 * earliest and latest end and says them (getSupportAccess), so the bounds aren't kept here.
 */
export const DEFAULT_SUPPORT_LENGTH_MS = 24 * 3_600_000;

/** A length as a person reads it, or undefined for one this app doesn't know (`until` among them). */
export function durationWords(duration: unknown): string | undefined {
  return SUPPORT_DURATIONS.find((one) => one.value === duration)?.label;
}

/** Whether a value is a length the API takes. */
export function isSupportDuration(
  value: unknown,
): value is SupportAccessDuration {
  return SUPPORT_DURATIONS.some((one) => one.value === value);
}

/** A moment as `<input type="datetime-local">` writes it, in this browser's own time. */
export function localInput(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** A `datetime-local` value as the moment it names, or undefined when it names none. */
export function fromLocalInput(value: string): Date | undefined {
  if (value.trim() === "") return undefined;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

/** A moment as the page shows it: "Dec 17, 9:00 AM". */
export function whenWords(iso: string): string {
  return formatDateTime(iso, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** How a grant or a support session ended. A reason this app doesn't know reads as ended. */
export function endedWords(reason: SupportEndReason | undefined): string {
  switch (reason) {
    case "expired":
      return "Ran out";
    case "turned-off":
      return "Turned off";
    case "exited":
      return "Support left";
    default:
      return "Ended";
  }
}
