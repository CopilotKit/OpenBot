import { botLookingBadge, botLookingState } from "@openbot/shared/bot-looking";
import type { ScheduleWords } from "@/lib/inbox/design-words";
import { OFF_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import type { ProactiveSetting, ProactivityPause } from "@/lib/proactive";
import { intervalLabel } from "@/lib/routines/merged";
import { followsChiefOfStaff, isProactive, ownInterval } from "./queries";

/** Who turned proactivity off for a person: their admin, or they themselves; null while it is on. */
export type ProactivityOff = "admin" | "self" | null;

/**
 * Whether a Bot looks for the person now, and when it doesn't, why. The one answer every screen that
 * says whether a Bot looks reads: the Proactivity tab's notice and Status row, its check rows on the
 * Overview tab and their own pages, the Routines pointer row and the Bots list. Derived in one place
 * so no two of them can disagree: a Bot whose Proactivity paused after 14 days unanswered once read
 * "Proactivity is paused" over a Status row saying "Looks every hour" (found in review, Dec 2026).
 *
 * - `off`: none of its checks is on. Its own switch; nothing else matters until it is on.
 * - `off-for-all`: on, but the person's admin, or they themselves, turned proactivity off for all
 *   their Bots.
 * - `paused`: on, but nothing it raised got an answer for 14 days, so it stopped looking until the
 *   person turns it back on (`pause` is the server's, with its sentence why).
 * - `read-only`: on, but nothing starts by itself while OpenBot is read-only for want of a payment.
 *   Last of the reasons not to: the others are still there once somebody has paid.
 * - `on`: it looks, on its schedule.
 */
export type BotLooking =
  | { state: "off" }
  | { state: "off-for-all"; by: "admin" | "self" }
  | { state: "paused"; pause: ProactivityPause }
  | { state: "read-only" }
  | { state: "on"; checks: readonly ProactiveSetting[] };

export function botLooking({
  checks,
  off,
  pause,
  readOnly = false,
}: {
  checks: readonly ProactiveSetting[];
  off: ProactivityOff;
  pause: ProactivityPause | null;
  /** Whether OpenBot is read-only for want of a payment (`useReadOnly`). */
  readOnly?: boolean;
}): BotLooking {
  // The one rule every reader asks (shared/bot-looking.ts), with what each state carries here.
  switch (
    botLookingState({
      on: isProactive(checks),
      offForAll: off !== null,
      paused: pause !== null,
    })
  ) {
    case "off":
      return { state: "off" };
    case "off-for-all":
      return { state: "off-for-all", by: off ?? "self" };
    case "paused":
      return { state: "paused", pause: pause as ProactivityPause };
    case "on":
      return readOnly ? { state: "read-only" } : { state: "on", checks };
  }
}

/** What a row says for proactivity turned off for all the person's Bots, by whom. */
export const OFF_FOR_ALL_LABEL = {
  admin: "Turned off by your admin",
  self: "Off for all your Bots",
} as const;

/** What a check's row says for a Bot whose Proactivity paused. */
export const PAUSED_LABEL = "Paused";

/** What a Bot's row in the Bots list says for one whose Proactivity paused. */
export const PROACTIVITY_PAUSED = botLookingBadge("paused")?.label ?? "";

/**
 * The word a check's row says in place of when it looks next, while the Bot doesn't look for a
 * reason that isn't the check's own switch; null while it looks (or is simply off, which the row says
 * from its own switch).
 */
export function stoppedLabel(looking: BotLooking | null): string | null {
  if (looking?.state === "off-for-all") return OFF_FOR_ALL_LABEL[looking.by];
  if (looking?.state === "paused") return PAUSED_LABEL;
  if (looking?.state === "read-only") return OFF_WHILE_READ_ONLY;
  return null;
}

/** The Status row's sentence, in the present tense, for each answer. */
export function lookingLine(looking: BotLooking, words: ScheduleWords): string {
  switch (looking.state) {
    case "off":
      return "Off. It doesn't look on its own.";
    case "off-for-all":
      return `${OFF_FOR_ALL_LABEL[looking.by]}. It looks again once proactivity is back on.`;
    case "paused":
      return "Paused. It doesn't look until you turn it back on.";
    case "read-only":
      return `${OFF_WHILE_READ_ONLY}.`;
    case "on":
      if (followsChiefOfStaff(looking.checks)) return words.looksOnSchedule;
      return `Looks ${intervalLabel(ownInterval(looking.checks)).toLowerCase()} and tells you when something needs you.`;
  }
}
