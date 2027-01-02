import { dateTimeFormat } from "@openbot/shared/time-text";

/**
 * Bot Admin's usage in words: the period, a number against the days before it, a sum of money and
 * the chart's sentence, as the prototype says them ("+18% vs the 30 days before", "of 62 with
 * access", "4 skipped by their condition", "Mostly Claude Sonnet 5.5"). Shared by the Activity tab,
 * Bot Admin home and the `get_bot_usage` card, so all three say the same thing the same way.
 */

/** "Last 7 days", "Last 30 days", "Last 90 days". */
export function periodLabel(days: number): string {
  return `Last ${days} days`;
}

/** Which way a number went against the days before: what the change line is marked with. */
export type Trend = "up" | "down" | "same";

export type Change = { words: string; trend: Trend };

/**
 * A number against the same number of days before it, as Copilot Studio's analytics say it ("%
 * change from the previous period") and the prototype words it: "+18% vs the 30 days before". From
 * none, a percentage means nothing, so it says so: "Up from none the 7 days before".
 */
export function changeAgainst(
  value: number,
  previous: number,
  days: number,
): Change {
  const before = `the ${days} days before`;
  if (previous <= 0)
    return value > 0
      ? { words: `Up from none ${before}`, trend: "up" }
      : { words: `Same as ${before}`, trend: "same" };
  const percent = Math.round(((value - previous) / previous) * 100);
  if (percent === 0) return { words: `Same as ${before}`, trend: "same" };
  return percent > 0
    ? { words: `+${percent}% vs ${before}`, trend: "up" }
    : { words: `${percent}% vs ${before}`, trend: "down" };
}

const DOLLARS = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** A sum in US dollars: "$22.31", "$1,204.50". */
export function usd(amount: number): string {
  return DOLLARS.format(Math.max(0, amount));
}

/** What spend shows when none of it had a price: an organization's own models aren't priced. */
export const NOT_PRICED = "Not priced";

/**
 * Whether a spend is only requests with no known price: an organization's own or self-hosted models,
 * whose cost is their host's, not a list price. Shown as {@link NOT_PRICED}, never as $0.00.
 */
export function notPriced(amount: number, unpricedRequests: number): boolean {
  return amount <= 0 && unpricedRequests > 0;
}

/**
 * A spend as a row shows it: "$12.40", or {@link NOT_PRICED} where it is only requests with no known
 * price. `unpricedRequests` is absent from a server older than the per-Bot count: read as none.
 */
export function spendWords(amount: number, unpricedRequests = 0): string {
  return notPriced(amount, unpricedRequests) ? NOT_PRICED : usd(amount);
}

const COUNT = new Intl.NumberFormat("en-US");

/** A count as a tile shows it: "1,204". */
export function count(value: number): string {
  return COUNT.format(value);
}

/** "1 conversation", "14 conversations". */
export function conversationsWords(value: number): string {
  return `${count(value)} ${value === 1 ? "conversation" : "conversations"}`;
}

/** "of 62 with access", or nothing where the server can't say how many may use the Bot. */
export function withAccessWords(withAccess: number | null): string | null {
  return withAccess === null ? null : `of ${count(withAccess)} with access`;
}

/** "3 failed", or nothing when none did. */
export function failedWords(failed: number): string | null {
  return failed > 0 ? `${count(failed)} failed` : null;
}

/** "4 skipped by their condition", or nothing when none was. */
export function skippedWords(skipped: number): string | null {
  return skipped > 0 ? `${count(skipped)} skipped by their condition` : null;
}

/**
 * What to know about the numbers, under the tiles: days are UTC, and spend is an estimate. A company
 * on the monthly plan (`onPlan`) is billed for what the estimate leaves out, so it says at what price.
 */
export function footnote(unpricedRequests: number, onPlan = false): string {
  const base = "Days are UTC. Spend is estimated from each model's list price.";
  if (unpricedRequests <= 0) return base;
  if (onPlan)
    return `${base} ${count(unpricedRequests)} ${
      unpricedRequests === 1
        ? "request had no known price, so this estimate leaves it out. Where a model has no known price, the monthly plan's bill uses Claude Opus list prices."
        : "requests had no known price, so this estimate leaves them out. Where a model has no known price, the monthly plan's bill uses Claude Opus list prices."
    }`;
  return `${base} ${count(unpricedRequests)} ${
    unpricedRequests === 1
      ? "request had no known price, so it adds nothing."
      : "requests had no known price, so they add nothing."
  }`;
}

const DAY = dateTimeFormat({
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const LONG_DAY = dateTimeFormat({
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

const at = (date: string) => new Date(`${date}T00:00:00Z`);

/** A day under its bar: "Dec 10". */
export function dayTick(date: string): string {
  return DAY.format(at(date));
}

/** A day as its bar's tooltip names it: "Thu, Dec 10". */
export function dayName(date: string): string {
  return LONG_DAY.format(at(date));
}

/** One line under a tile's number. `tone` marks a count of failures, as the scheme's colors mean. */
export type TileNote = { words: string; tone?: "failed" };

/** One stat card: its label, its number, what to know under it, and the change against before. */
export type Tile = {
  label: string;
  value: string;
  notes: readonly TileNote[];
  change?: Change;
};

type Counted = { value: number; previous: number };
type Spend = {
  estimatedUsd: number;
  previousUsd: number;
  mostlyModel: string | null;
  unpricedRequests: number;
};

/** One Bot's numbers, as the API answers them and as `get_bot_usage` carries them. */
export type BotNumbers = {
  conversations: Counted;
  people: Counted & { withAccess: number | null };
  runs: Counted & { failed: number };
  scheduledRuns: Counted & { skippedByCondition: number };
  spend: Spend;
};

/** The organization's numbers, as the API answers them and as `get_bot_usage` carries them. */
export type OrganizationNumbers = {
  bots: { value: number; active: number };
  conversations: Counted;
  people: Counted & { inWorkspace: number };
  spend: Spend;
};

const notes = (...lines: (TileNote | null)[]): TileNote[] =>
  lines.filter((line): line is TileNote => line !== null);
const note = (words: string | null, tone?: "failed"): TileNote | null =>
  words === null ? null : tone ? { words, tone } : { words };

/**
 * A Bot's Activity as five stat cards, in the prototype's words: Conversations, People using it (of
 * how many may), Runs with the failed ones beside them (as Microsoft 365's Exceptions and Glean's
 * Runs by outcome sit beside usage), Routine and trigger runs with those their condition skipped,
 * and Estimated spend with the model most of it went to. `modelName` names a model as the model
 * picker does.
 */
export function botTiles(
  usage: BotNumbers,
  days: number,
  modelName: (id: string) => string,
): Tile[] {
  return [
    {
      label: "Conversations",
      value: count(usage.conversations.value),
      notes: [],
      change: changeAgainst(
        usage.conversations.value,
        usage.conversations.previous,
        days,
      ),
    },
    {
      label: "People using it",
      value: count(usage.people.value),
      notes: notes(note(withAccessWords(usage.people.withAccess))),
      change: changeAgainst(usage.people.value, usage.people.previous, days),
    },
    {
      label: "Runs",
      value: count(usage.runs.value),
      notes: notes(note(failedWords(usage.runs.failed), "failed")),
      change: changeAgainst(usage.runs.value, usage.runs.previous, days),
    },
    {
      label: "Routine and trigger runs",
      value: count(usage.scheduledRuns.value),
      notes: notes(note(skippedWords(usage.scheduledRuns.skippedByCondition))),
      change: changeAgainst(
        usage.scheduledRuns.value,
        usage.scheduledRuns.previous,
        days,
      ),
    },
    spendTile(usage.spend, days, modelName),
  ];
}

function spendTile(
  spend: Spend,
  days: number,
  modelName: (id: string) => string,
): Tile {
  // Only requests with no known price: no sum to show, and nothing to compare with the days before.
  if (notPriced(spend.estimatedUsd, spend.unpricedRequests))
    return { label: "Estimated spend", value: NOT_PRICED, notes: [] };
  return {
    label: "Estimated spend",
    value: usd(spend.estimatedUsd),
    notes: notes(
      note(spend.mostlyModel ? `Mostly ${modelName(spend.mostlyModel)}` : null),
    ),
    change: changeAgainst(spend.estimatedUsd, spend.previousUsd, days),
  };
}

/**
 * Bot Admin home's four stat cards, in the prototype's words: Bots and how many ran, Conversations,
 * Estimated spend, and People using bots of everyone in the workspace.
 */
export function organizationTiles(
  usage: OrganizationNumbers,
  days: number,
  modelName: (id: string) => string,
): Tile[] {
  return [
    {
      label: "Bots",
      value: count(usage.bots.value),
      notes: [{ words: `${count(usage.bots.active)} active` }],
    },
    {
      label: "Conversations",
      value: count(usage.conversations.value),
      notes: [],
      change: changeAgainst(
        usage.conversations.value,
        usage.conversations.previous,
        days,
      ),
    },
    spendTile(usage.spend, days, modelName),
    {
      label: "People using bots",
      value: count(usage.people.value),
      notes: [
        { words: `of ${count(usage.people.inWorkspace)} in the workspace` },
      ],
      change: changeAgainst(usage.people.value, usage.people.previous, days),
    },
  ];
}

/**
 * The chart in one sentence, for whoever can't see it: "42 conversations over the last 7 days,
 * busiest on Dec 15". None says so.
 */
export function perDaySummary(
  perDay: readonly { date: string; conversations: number }[],
  days: number,
): string {
  const total = perDay.reduce((sum, day) => sum + day.conversations, 0);
  if (total === 0) return `No conversations over the last ${days} days`;
  const busiest = perDay.reduce((best, day) =>
    day.conversations > best.conversations ? day : best,
  );
  return `${conversationsWords(total)} over the last ${days} days, busiest on ${dayTick(busiest.date)}`;
}
