import type {
  TokenUsageGrouping,
  TokenUsageInterval,
} from "@/lib/token-usage/queries";
import { RANGES, type UsageRange } from "@/lib/token-usage/view";

/**
 * What `get_usage` answers, as its card reads it: how many tokens model calls used over some days,
 * a person's own (`mine`) or, for an admin, the organization's. The server's shape, read leniently:
 * anything missing or of the wrong kind is left out or zero, never a crash in the conversation.
 */

export type UsageScopeAsked = "mine" | "organization";

export type UsageCounts = {
  requests: number;
  unreportedRequests: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
};

export type UsagePeriod = {
  start: string;
  totalTokens: number;
  groups: { key: string | null; totalTokens: number }[];
  otherTokens: number;
};

export type UsageGroup = {
  key: string | null;
  name: string;
  email: string | null;
  provider: string | null;
  people: number;
  requests: number;
  unreportedRequests: number;
  /** Input, with what was read from and written to the cache. */
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
};

export type UsageResult = {
  kind: "usage";
  action: UsageScopeAsked;
  range: UsageRange | null;
  from: string;
  to: string;
  interval: TokenUsageInterval;
  groupBy: TokenUsageGrouping;
  people: number;
  totals: UsageCounts;
  /** The first page's bars; a page after the first has none. */
  periods: UsagePeriod[] | null;
  groups: UsageGroup[];
  next: string | null;
  notes: string[];
  screens: { label: string; path: string }[];
};

type Loose = Record<string, unknown>;

const isObject = (value: unknown): value is Loose =>
  !!value && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown): string | null =>
  typeof value === "string" ? value : null;
const number = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

function oneOf<T extends string>(
  value: unknown,
  values: readonly T[],
): T | null {
  return typeof value === "string" && values.includes(value as T)
    ? (value as T)
    : null;
}

function rows<T>(value: unknown, read: (row: Loose) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!isObject(row)) return [];
    const one = read(row);
    return one === null ? [] : [one];
  });
}

function countsOf(value: unknown): UsageCounts {
  const counts = isObject(value) ? value : {};
  return {
    requests: number(counts.requests),
    unreportedRequests: number(counts.unreportedRequests),
    inputTokens: number(counts.inputTokens),
    cacheReadTokens: number(counts.cacheReadTokens),
    cacheWriteTokens: number(counts.cacheWriteTokens),
    outputTokens: number(counts.outputTokens),
    reasoningTokens: number(counts.reasoningTokens),
    totalTokens: number(counts.totalTokens),
  };
}

const INTERVALS = ["day", "week", "month"] as const;
const GROUPINGS = ["person", "team", "bot", "model"] as const;

/** The answer, when `value` is `get_usage`'s: an object, or the JSON text of one. */
export function usageResultOf(value: unknown): UsageResult | undefined {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return undefined;
    }
  }
  if (!isObject(parsed) || parsed.kind !== "usage") return undefined;
  const action = oneOf(parsed.action, ["mine", "organization"] as const);
  const from = text(parsed.from);
  const to = text(parsed.to);
  if (!action || !from || !to) return undefined;
  return {
    kind: "usage",
    action,
    range: oneOf(parsed.range, Object.keys(RANGES) as UsageRange[]),
    from,
    to,
    interval: oneOf(parsed.interval, INTERVALS) ?? "day",
    groupBy:
      oneOf(parsed.groupBy, GROUPINGS) ??
      (action === "mine" ? "bot" : "person"),
    people: number(parsed.people),
    totals: countsOf(parsed.totals),
    periods: Array.isArray(parsed.periods)
      ? rows(parsed.periods, (period) => {
          const start = text(period.start);
          return start
            ? {
                start,
                totalTokens: number(period.totalTokens),
                groups: rows(period.groups, (group) => ({
                  key: text(group.key),
                  totalTokens: number(group.totalTokens),
                })),
                otherTokens: number(period.otherTokens),
              }
            : null;
        })
      : null,
    groups: rows(parsed.groups, (group) => {
      const name = text(group.name);
      return name === null
        ? null
        : {
            key: text(group.key),
            name,
            email: text(group.email),
            provider: text(group.provider),
            people: number(group.people),
            requests: number(group.requests),
            unreportedRequests: number(group.unreportedRequests),
            inputTokens: number(group.inputTokens),
            outputTokens: number(group.outputTokens),
            totalTokens: number(group.totalTokens),
          };
    }),
    next: text(parsed.next),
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
