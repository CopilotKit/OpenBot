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

/** The lengths an admin can choose, in the order they're offered. 24 hours is chosen first. */
export const SUPPORT_DURATIONS: readonly {
  value: SupportAccessDuration;
  label: string;
}[] = [
  { value: "4h", label: "4 hours" },
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
];

export const DEFAULT_SUPPORT_DURATION: SupportAccessDuration = "24h";

/** A length as a person reads it, or undefined for one this app doesn't know. */
export function durationWords(duration: unknown): string | undefined {
  return SUPPORT_DURATIONS.find((one) => one.value === duration)?.label;
}

/** Whether a value is a length the API takes. */
export function isSupportDuration(
  value: unknown,
): value is SupportAccessDuration {
  return SUPPORT_DURATIONS.some((one) => one.value === value);
}

/** How long a length is, for a preview of when it would end. */
export const DURATION_MS: Record<SupportAccessDuration, number> = {
  "4h": 4 * 60 * 60_000,
  "24h": 24 * 60 * 60_000,
  "7d": 7 * 24 * 60 * 60_000,
};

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
