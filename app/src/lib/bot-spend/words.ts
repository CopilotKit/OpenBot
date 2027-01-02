import { dateTimeFormat } from "@openbot/shared/time-text";
import { NOT_PRICED, notPriced, usd } from "@/lib/bot-usage/words";

/**
 * A Bot's monthly spend limit in words, for its Overview row, its limit form and
 * `manage_bot_spend_limit`'s card alike, so the three say the same thing.
 */

/** Where the month's spend stands against the limit. */
export type SpendState = "none" | "under" | "near" | "reached";

/** A state the server sent, or `under` for one this app doesn't know yet (the spec says so). */
export function spendStateOf(state: unknown): SpendState {
  return state === "none" ||
    state === "under" ||
    state === "near" ||
    state === "reached"
    ? state
    : "under";
}

/** The least and the most a limit may be, in US dollars (the spec's BotSpendLimitRequest). */
export const SPEND_LIMIT_MIN_USD = 1;
export const SPEND_LIMIT_MAX_USD = 1_000_000;

/** How much of the limit is spent, 0 to 100, for the bar. Past the limit the bar is full. */
export function spentPercent(
  spentUsd: number,
  limitUsd: number | null,
): number {
  if (limitUsd === null || limitUsd <= 0) return 0;
  return Math.min(100, Math.max(0, (spentUsd / limitUsd) * 100));
}

/**
 * "$12.40 of $50.00", or "$12.40" with no limit. A month of only requests with no known price (an
 * organization's own models, which don't count toward the limit) is "Not priced", never "$0.00":
 * "Not priced · $50.00 limit".
 */
export function spendLine(
  spentUsd: number,
  limitUsd: number | null,
  unpricedRequests = 0,
): string {
  if (notPriced(spentUsd, unpricedRequests))
    return limitUsd === null
      ? NOT_PRICED
      : `${NOT_PRICED} · ${usd(limitUsd)} limit`;
  return limitUsd === null
    ? usd(spentUsd)
    : `${usd(spentUsd)} of ${usd(limitUsd)}`;
}

/** "$12.40 of $50.00", or "$12.40 · No limit": a Bot's line in the new design's Monthly spend. */
export function spendSummary(
  spentUsd: number,
  limitUsd: number | null,
  unpricedRequests = 0,
): string {
  return limitUsd === null
    ? `${spendLine(spentUsd, null, unpricedRequests)} · No limit`
    : spendLine(spentUsd, limitUsd, unpricedRequests);
}

/**
 * Under the bar on a Bot's limit page in the new design: what the limit does, in the design's words
 * (prototype 14309), with the day the month resets.
 */
export function limitHint(resetsAt: string, canChange = true): string {
  // Somebody who can't change the limit is told who can raise it, not asked to.
  const raiser = canChange ? "you raise" : "an admin raises";
  return `At the limit, work in progress can finish. New runs wait until ${resetDay(resetsAt)} UTC or until ${raiser} the limit.`;
}

/** The new design's one error for a limit it can't take (prototype 14388). */
export const LIMIT_TOO_LOW = "Enter a limit of at least $1.00.";

/** A limit as a card and a form read it: "$150 a month", or "No limit". */
export function limitWords(limitUsd: number | null): string {
  return limitUsd === null ? "No limit" : `${usd(limitUsd)} a month`;
}

const RESET_DAY = dateTimeFormat(
  { month: "long", day: "numeric", timeZone: "UTC" },
  "en-US",
);

/** "January 1": the day the month's spend counts from nothing again (UTC), never broken inside. */
export function resetDay(resetsAt: string): string {
  return RESET_DAY.format(resetsAt);
}

/**
 * The line under the bar: what the state means for the Bot, in one sentence. At the limit, what
 * happens and how it ends, as Claude ("until … or until an admin raises it") and OpenAI say it.
 */
export function spendNote(state: SpendState, resetsAt: string): string {
  const day = resetDay(resetsAt);
  switch (state) {
    case "none":
      return "No monthly limit. An admin can set one.";
    case "reached":
      return `Limit reached. It can't start anything new until ${day}, unless an admin raises the limit.`;
    case "near":
      return `Close to the limit. Resets ${day}.`;
    default:
      return `Resets ${day}.`;
  }
}

/**
 * A limit typed in the form, in dollars kept to the cent, or an error to show under the field. The
 * server holds the same bounds.
 */
export function limitTyped(
  typed: string,
): { ok: true; usd: number } | { ok: false; error: string } {
  const text = typed.trim().replace(/^\$/, "").replaceAll(",", "");
  const amount = Number(text);
  if (text === "" || !Number.isFinite(amount))
    return { ok: false, error: "Enter an amount in US dollars." };
  if (amount < SPEND_LIMIT_MIN_USD)
    return { ok: false, error: "A limit is at least $1 a month." };
  if (amount > SPEND_LIMIT_MAX_USD)
    return { ok: false, error: "A limit is at most $1,000,000 a month." };
  return { ok: true, usd: Math.round(amount * 100) / 100 };
}
