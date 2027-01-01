import { formatDate } from "@openbot/shared/time-text";
import type { LicenceStanding } from "./queries";

/*
 * The license in words, said the same in the bar at the top, on Admin's License page and on a Bot's
 * card.
 */

export const LICENSE_TITLE = "License";
export const LICENSE_SENTENCE =
  "See when this OpenBot's license ends, ask for more time, and put in a new key.";
/** The page's sentence on a paid license, whose end is its key's. */
export const PAID_LICENSE_SENTENCE =
  "See when this OpenBot's license key ends, ask for more time, and put in a new key.";
/** The page's sentence where the license has a billing state. */
export const PLAN_LICENSE_SENTENCE =
  "See where this OpenBot's license stands, and add or update its card.";
export const LICENSE_PATH = "/admin/license";
/** Where a new key comes from, in a browser. */
export const KEY_PAGE_URL =
  "https://dashboard.operations.copilotkit.ai/openbot/license";
/** The section of the guide a company installs OpenBot from with the steps for a new key, in full. */
export const KEY_GUIDE_URL =
  "https://open.bot/resources/enterprise-agent-guide#when-the-trial-is-ending";

/*
 * A paid license works by keys, each issued for a while and replaced by the next, so the end OpenBot
 * reads is the key's and never the plan's. Grafana's license page keeps its license and its token
 * apart the same way. A trial's end and an evaluation's are the end.
 */
/** Where the server knows the next key comes by itself. */
export const RENEWS = "This license renews by itself.";
export const NOTHING_NEEDED = "There's nothing you need to do.";
export const NEXT_KEY = "A new key arrives before then.";
/** Where it doesn't. */
export const PLAN_MAY_RUN_LONGER = "Your plan may run longer than this key.";

/** What an ended license means: OpenBot runs on, until something restarts it. */
export const WHEN_ENDED =
  "OpenBot won't start again after its next restart until a new key is in.";

/** The same where a card is what it needs, and no new key. */
export const WHEN_ENDED_UNTIL_THEN =
  "Until then, OpenBot won't start again after its next restart.";

/** Who to write to for a new key once a license has ended. */
export const LICENSE_CONTACT = "sales@copilotkit.ai";

/** "January 14, 2027": the exact day, with its year. */
export function endDay(endsAt: number): string {
  return formatDate(endsAt, { day: "numeric", month: "long", year: "numeric" });
}

/** "23 days left", "1 day left", "Less than a day left", "Ended". */
export function daysLeftText({
  daysLeft,
  ended,
}: Pick<LicenceStanding, "daysLeft" | "ended">): string {
  if (ended) return "Ended";
  if (daysLeft === 0) return "Less than a day left";
  return `${daysLeft} ${daysLeft === 1 ? "day" : "days"} left`;
}

/** "Ends on", or of a paid license's key, "This key ends on"; and once it has ended. */
export function endLabel({
  kind,
  ended,
}: Pick<LicenceStanding, "kind" | "ended">): string {
  if (kind === "paid") return ended ? "This key ended on" : "This key ends on";
  return ended ? "Ended on" : "Ends on";
}

/** "Trial", "Paid" or "Evaluation". */
export const KIND_WORDS: Record<LicenceStanding["kind"], string> = {
  trial: "Trial",
  paid: "Paid",
  evaluation: "Evaluation",
};

const WHAT_ENDS: Record<LicenceStanding["kind"], string> = {
  trial: "Your OpenBot trial",
  paid: "Your OpenBot license key",
  evaluation: "Your OpenBot license",
};

/** "Your OpenBot trial ends on January 14, 2027. 23 days left." */
export function licenceSentence(standing: LicenceStanding): string {
  const what = WHAT_ENDS[standing.kind];
  const day = endDay(standing.endsAt);
  return standing.ended
    ? `${what} ended on ${day}.`
    : `${what} ends on ${day}. ${daysLeftText(standing)}.`;
}
