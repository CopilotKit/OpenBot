import { queryOptions } from "@tanstack/react-query";
import { everyPage } from "@/lib/api/every-page";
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
  detail: (reportId: string) => ["bug-reports", "detail", reportId] as const,
};

/** Every report in `scope`, newest first, as the server orders them. */
export function bugReportListQueryOptions(scope: BugReportScope = "mine") {
  return queryOptions({
    queryKey: bugReportKeys.list(scope),
    queryFn: (): Promise<BugReportRecord[]> =>
      everyPage(async (cursor) => {
        const page = await listBugReports(
          organizationId(),
          {
            ...(scope === "mine" ? {} : { scope }),
            ...(cursor ? { cursor } : {}),
          },
          { fallback: "Couldn't load the bug reports." },
        );
        return { items: page.bugReports, nextCursor: page.nextCursor };
      }),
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
