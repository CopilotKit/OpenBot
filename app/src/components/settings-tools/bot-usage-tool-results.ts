import type { BotNumbers, OrganizationNumbers } from "@/lib/bot-usage/words";
import { type BotLook, botLookOf } from "./card-bot";

/**
 * What `get_bot_usage` answers, as its card reads it: how one Bot is used, as its Activity tab shows
 * it, or the organization's Bots together, as Bot Admin home shows them. The server's shape, read
 * leniently: anything missing or of the wrong kind is zero or left out, never a crash in the
 * conversation. Counts and names only: the answer never carries what anybody wrote.
 */

export type BotUsageDay = { date: string; conversations: number };
export type BotUsagePerson = {
  personId: string;
  name: string;
  conversations: number;
};
export type BotUsageBotRow = BotLook & {
  botId: string;
  name: string;
  conversations: number;
  people: number;
  estimatedUsd: number;
  /** Its requests with no known price: 0 from a server older than the per-Bot count. */
  unpricedRequests: number;
  lastActiveAt: string;
};

export type BotUsageResult = {
  kind: "bot_usage";
  action: "bot" | "organization";
  days: number;
  from: string;
  to: string;
  bot:
    | (BotNumbers &
        BotLook & {
          botId: string;
          name: string;
          perDay: BotUsageDay[];
          mostActive: BotUsagePerson[];
        })
    | null;
  organization: (OrganizationNumbers & { byBot: BotUsageBotRow[] }) | null;
  notes: string[];
  screens: { label: string; path: string }[];
};

type Loose = Record<string, unknown>;

const isObject = (value: unknown): value is Loose =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string | null =>
  typeof value === "string" ? value : null;
const number = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
const orNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function rows<T>(value: unknown, read: (row: Loose) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!isObject(row)) return [];
    const one = read(row);
    return one === null ? [] : [one];
  });
}

const objectOf = (value: unknown): Loose => (isObject(value) ? value : {});

function counted(value: unknown) {
  const it = objectOf(value);
  return { value: number(it.value), previous: number(it.previous) };
}

function spendOf(value: unknown) {
  const it = objectOf(value);
  return {
    estimatedUsd: number(it.estimatedUsd),
    previousUsd: number(it.previousUsd),
    mostlyModel: text(it.mostlyModel),
    unpricedRequests: number(it.unpricedRequests),
  };
}

function botOf(value: unknown): BotUsageResult["bot"] {
  if (!isObject(value)) return null;
  const botId = text(value.botId);
  if (!botId) return null;
  const people = objectOf(value.people);
  const runs = objectOf(value.runs);
  const scheduled = objectOf(value.scheduledRuns);
  return {
    botId,
    name: text(value.name) || botId,
    ...botLookOf(value),
    conversations: counted(value.conversations),
    people: { ...counted(people), withAccess: orNull(people.withAccess) },
    runs: { ...counted(runs), failed: number(runs.failed) },
    scheduledRuns: {
      ...counted(scheduled),
      skippedByCondition: number(scheduled.skippedByCondition),
    },
    spend: spendOf(value.spend),
    perDay: rows(value.perDay, (day) => {
      const date = text(day.date);
      return date ? { date, conversations: number(day.conversations) } : null;
    }),
    mostActive: rows(value.mostActive, (person) => {
      const personId = text(person.personId);
      const name = text(person.name);
      return personId && name
        ? { personId, name, conversations: number(person.conversations) }
        : null;
    }),
  };
}

function organizationOf(value: unknown): BotUsageResult["organization"] {
  if (!isObject(value)) return null;
  const bots = objectOf(value.bots);
  const people = objectOf(value.people);
  return {
    bots: { value: number(bots.value), active: number(bots.active) },
    conversations: counted(value.conversations),
    people: { ...counted(people), inWorkspace: number(people.inWorkspace) },
    spend: spendOf(value.spend),
    byBot: rows(value.byBot, (row) => {
      const botId = text(row.botId);
      return botId
        ? {
            botId,
            name: text(row.name) || botId,
            ...botLookOf(row),
            conversations: number(row.conversations),
            people: number(row.people),
            estimatedUsd: number(row.estimatedUsd),
            unpricedRequests: number(row.unpricedRequests),
            lastActiveAt: text(row.lastActiveAt) ?? "",
          }
        : null;
    }),
  };
}

/** The answer, when `value` is `get_bot_usage`'s: an object, or the JSON text of one. */
export function botUsageResultOf(value: unknown): BotUsageResult | undefined {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return undefined;
    }
  }
  if (!isObject(parsed) || parsed.kind !== "bot_usage") return undefined;
  const action =
    parsed.action === "bot" || parsed.action === "organization"
      ? parsed.action
      : null;
  const from = text(parsed.from);
  const to = text(parsed.to);
  if (!action || !from || !to) return undefined;
  const bot = action === "bot" ? botOf(parsed.bot) : null;
  const organization =
    action === "organization" ? organizationOf(parsed.organization) : null;
  if (!bot && !organization) return undefined;
  return {
    kind: "bot_usage",
    action,
    days: number(parsed.days) || 30,
    from,
    to,
    bot,
    organization,
    notes: Array.isArray(parsed.notes)
      ? parsed.notes.filter((note): note is string => typeof note === "string")
      : [],
    screens: rows(parsed.screens, (screen) =>
      typeof screen.label === "string" && typeof screen.path === "string"
        ? { label: screen.label, path: screen.path }
        : null,
    ),
  };
}
