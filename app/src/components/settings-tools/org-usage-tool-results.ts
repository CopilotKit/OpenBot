import { type BotLook, botLookOf } from "./card-bot";

/**
 * What `get_run_usage` and `get_plan_price` answer, as their cards read them: the Usage page's runs
 * and the Estimate your bill page's three numbers. The server's shapes, read leniently: anything
 * missing or of the wrong kind is zero or left out, never a crash in the conversation.
 */

export type RunUsageBotRow = BotLook & {
  botId: string;
  /** Null: a Bot that ran and was deleted since. */
  name: string | null;
  runs: number;
};

export type RunUsageResult = {
  kind: "run_usage";
  /** Whose runs these are: the person's own, or everybody's in the organization. */
  action: "mine" | "organization";
  /** Set where everybody's were asked for and the person's own were answered, as the page does. */
  askedFor: "organization" | null;
  days: number;
  total: number;
  perDay: { date: string; runs: number }[];
  byBot: RunUsageBotRow[];
  notes: string[];
  screens: { label: string; path: string }[];
};

export type PlanPriceResult = {
  kind: "plan_price";
  price: { seats: number; monthlyCents: number; nextSeatCents: number } | null;
  why: "priced" | "admins_only" | "not_managed_here" | "no_plan";
  notes: string[];
  screens: { label: string; path: string }[];
};

type Loose = Record<string, unknown>;

const isObject = (value: unknown): value is Loose =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string | null =>
  typeof value === "string" ? value : null;
const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;

function rows<T>(value: unknown, read: (row: Loose) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!isObject(row)) return [];
    const one = read(row);
    return one === null ? [] : [one];
  });
}

/** An object, or the JSON text of one. */
function parsed(value: unknown): Loose | undefined {
  let it = value;
  if (typeof it === "string") {
    try {
      it = JSON.parse(it);
    } catch {
      return undefined;
    }
  }
  return isObject(it) ? it : undefined;
}

const notesOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((note): note is string => typeof note === "string")
    : [];

const screensOf = (value: unknown) =>
  rows(value, (screen) =>
    typeof screen.label === "string" && typeof screen.path === "string"
      ? { label: screen.label, path: screen.path }
      : null,
  );

/** The answer, when `value` is `get_run_usage`'s. */
export function runUsageResultOf(value: unknown): RunUsageResult | undefined {
  const it = parsed(value);
  if (it?.kind !== "run_usage") return undefined;
  const action =
    it.action === "mine" || it.action === "organization" ? it.action : null;
  if (!action) return undefined;
  return {
    kind: "run_usage",
    action,
    askedFor: it.askedFor === "organization" ? "organization" : null,
    days: count(it.days) || 7,
    total: count(it.total),
    perDay: rows(it.perDay, (day) => {
      const date = text(day.date);
      return date ? { date, runs: count(day.runs) } : null;
    }),
    byBot: rows(it.byBot, (row) => {
      const botId = text(row.botId);
      return botId
        ? {
            botId,
            name: text(row.name),
            // A Bot the server holds no look for says null: the card finds it in the person's list, or draws it neutral.
            ...botLookOf(row),
            runs: count(row.runs),
          }
        : null;
    }),
    notes: notesOf(it.notes),
    screens: screensOf(it.screens),
  };
}

const WHY = new Set<PlanPriceResult["why"]>([
  "priced",
  "admins_only",
  "not_managed_here",
  "no_plan",
]);

/** The answer, when `value` is `get_plan_price`'s. */
export function planPriceResultOf(value: unknown): PlanPriceResult | undefined {
  const it = parsed(value);
  if (it?.kind !== "plan_price") return undefined;
  const price = isObject(it.price)
    ? {
        seats: count(it.price.seats),
        monthlyCents: count(it.price.monthlyCents),
        nextSeatCents: count(it.price.nextSeatCents),
      }
    : null;
  const why = WHY.has(it.why as PlanPriceResult["why"])
    ? (it.why as PlanPriceResult["why"])
    : price
      ? "priced"
      : "not_managed_here";
  return {
    kind: "plan_price",
    price: why === "priced" ? price : null,
    why: why === "priced" && !price ? "not_managed_here" : why,
    notes: notesOf(it.notes),
    screens: screensOf(it.screens),
  };
}
