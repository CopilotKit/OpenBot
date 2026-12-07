import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  getBugReport,
  listBugReports,
} from "@/lib/api/generated/bug-reports/bug-reports";
import type { BugReport } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

/** One report, as the server answers it to the person who made it and to the organization's admins. */
export type BugReportRecord = BugReport;

/** Whose reports a list holds: the person's own, or, for an admin, everyone's in the organization. */
export type BugReportScope = "mine" | "organization";

export const bugReportKeys = {
  all: ["bug-reports"] as const,
  list: (scope: BugReportScope = "mine") =>
    ["bug-reports", "list", { scope }] as const,
  /** One search of the reports in `scope`, a page at a time: under `list`, so what refreshes it refreshes this. */
  listPages: (scope: BugReportScope = "mine", search = "") =>
    ["bug-reports", "list", { scope }, { search }] as const,
  detail: (reportId: string) => ["bug-reports", "detail", reportId] as const,
};

/** One page of reports, newest first, and where the next one starts. */
export type BugReportListPage = {
  bugReports: BugReportRecord[];
  nextCursor: string | null;
};

/**
 * The reports in `scope`, newest first as the server orders them, a page at a time (the API's 50).
 * With a search, only those whose words, reporter or number match it: the server's search, so a
 * report past the first page is found.
 */
export function bugReportListPagesQueryOptions(
  scope: BugReportScope = "mine",
  search = "",
) {
  return infiniteQueryOptions({
    queryKey: bugReportKeys.listPages(scope, search),
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }): Promise<BugReportListPage> => {
      const page = await listBugReports(
        organizationId(),
        {
          ...(scope === "mine" ? {} : { scope }),
          ...(search ? { search } : {}),
          ...(pageParam ? { cursor: pageParam as string } : {}),
        },
        { signal, fallback: "Couldn't load the bug reports." },
      );
      return { bugReports: page.bugReports, nextCursor: page.nextCursor };
    },
    getNextPageParam: (page: BugReportListPage) => page.nextCursor ?? undefined,
  });
}

export function bugReportQueryOptions(reportId: string) {
  return queryOptions({
    queryKey: bugReportKeys.detail(reportId),
    queryFn: (): Promise<BugReportRecord> =>
      getBugReport(organizationId(), reportId, {
        fallback: "Couldn't load this bug report.",
      }),
  });
}
