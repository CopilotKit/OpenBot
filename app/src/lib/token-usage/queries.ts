import { infiniteQueryOptions } from "@tanstack/react-query";
import type {
  TokenUsageGroup,
  TokenUsageGroupByParameter,
  TokenUsageIntervalParameter,
  TokenUsageReport,
} from "@/lib/api/generated/model";
import {
  exportTokenUsage,
  getTokenUsage,
} from "@/lib/api/generated/token-usage/token-usage";
import { organizationId } from "@/lib/api/request";

/**
 * How many tokens model calls used, as the server counts them (`getTokenUsage`): an admin's view of
 * everybody in the organization, or a person's own (`person: "me"`). Counts only; nothing anybody
 * wrote or a model answered is ever in it.
 */
export type TokenUsage = TokenUsageReport;
export type TokenUsageGroupRow = TokenUsageGroup;
export type TokenUsageInterval = TokenUsageIntervalParameter;
export type TokenUsageGrouping = TokenUsageGroupByParameter;

/** What one report is asked for. Days are UTC, both included. */
export type TokenUsageQuery = {
  from: string;
  to: string;
  interval: TokenUsageInterval;
  groupBy: TokenUsageGrouping;
  /** `me` for the person's own; absent for everybody's, which only an admin may read. */
  person?: "me";
};

export const tokenUsageKeys = {
  all: ["token-usage"] as const,
  report: (query: TokenUsageQuery) =>
    [
      "token-usage",
      "report",
      { ...query, person: query.person ?? null },
    ] as const,
};

/**
 * One report: the totals, every period's totals and the five largest groups in each, and the
 * groups a page at a time, largest first. Each page answers the same totals and periods (they are
 * the range's, not the page's); the screen reads them from the first page and the groups from all.
 */
export function tokenUsageQueryOptions(query: TokenUsageQuery) {
  return infiniteQueryOptions({
    queryKey: tokenUsageKeys.report(query),
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }): Promise<TokenUsage> =>
      getTokenUsage(
        organizationId(),
        {
          from: query.from,
          to: query.to,
          interval: query.interval,
          groupBy: query.groupBy,
          ...(query.person ? { person: query.person } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
          limit: 50,
        },
        { signal, fallback: "Couldn't load token usage." },
      ),
    getNextPageParam: (page: TokenUsage) => page.nextCursor || undefined,
  });
}

/** The CSV behind the Export button, its file name, and how much of what matched it holds. */
export type TokenUsageExport = {
  csv: string;
  filename: string;
  /** Set when more rows matched than the file holds: the number it holds. */
  truncatedAt?: number;
};

/**
 * The same days, interval and person as the screen, as one file, so the file and the screen agree.
 * A verdict about this moment, not cached state, so no key: the page downloads it once per press.
 */
export async function exportTokenUsageFile(
  query: Omit<TokenUsageQuery, "groupBy">,
): Promise<TokenUsageExport> {
  let truncatedAt: number | undefined;
  const csv = await exportTokenUsage(
    organizationId(),
    {
      from: query.from,
      to: query.to,
      interval: query.interval,
      ...(query.person ? { person: query.person } : {}),
    },
    {
      fallback: "Couldn't export token usage. Try again.",
      onResponse: (response) => {
        const held = Number(response.headers.get("openbot-export-truncated"));
        if (Number.isInteger(held) && held > 0) truncatedAt = held;
      },
    },
  );
  return {
    csv,
    filename: `token-usage-${query.from}-to-${query.to}.csv`,
    ...(truncatedAt === undefined ? {} : { truncatedAt }),
  };
}
