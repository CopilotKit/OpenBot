import { formatDate } from "@openbot/shared/time-text";
import type { LicenceStanding } from "./queries";

/*
 * The license in words, said the same in the bar at the top, on Admin's License page and on a Bot's
 * card.
 */

export const LICENSE_TITLE = "License";
export const LICENSE_SENTENCE =
  "See when this OpenBot's license ends, ask for more time, and put in a new key.";
export const LICENSE_PATH = "/admin/license";

/** What an ended license means: OpenBot runs on, until something restarts it. */
export const WHEN_ENDED =
  "OpenBot won't start again after its next restart until a new key is in.";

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

/** "Trial", "Paid" or "Evaluation". */
export const KIND_WORDS: Record<LicenceStanding["kind"], string> = {
  trial: "Trial",
  paid: "Paid",
  evaluation: "Evaluation",
};

/** "Your OpenBot trial ends on January 14, 2027. 23 days left." */
export function licenceSentence(standing: LicenceStanding): string {
  const what =
    standing.kind === "trial" ? "Your OpenBot trial" : "Your OpenBot license";
  const day = endDay(standing.endsAt);
  return standing.ended
    ? `${what} ended on ${day}.`
    : `${what} ends on ${day}. ${daysLeftText(standing)}.`;
}
