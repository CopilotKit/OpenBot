import { type QueryClient, mutationOptions } from "@tanstack/react-query";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { desktopShell } from "@/lib/desktop/shell";
import { frontEndRelease } from "@/lib/desktop/problems";
import { type BugReportCreated, createBugReport } from "./api-shim";
import { bugReportKeys } from "./queries";
import { recentFailures } from "./recent-failures";

const FALLBACK = "Couldn't send the report. Try again.";

/** What a person fills in. Everything else a report carries is added here or by the server. */
export type BugReportInput = {
  whatHappened: string;
  expected: string;
  /** The app path they were on when they chose Report a bug, without its query. */
  pageUrl: string | undefined;
  attachments: File[];
};

/**
 * What the app adds to a report itself: its own release, whether it is the web app or OpenBot
 * Desktop, the browser, and the request ids of its last failed requests. Never a body, a token or
 * a query string (lib/bug-reports/recent-failures.ts).
 */
export function clientContext() {
  return {
    appVersion: frontEndRelease(),
    platform: desktopShell() === null ? ("web" as const) : ("desktop" as const),
    userAgent: navigator.userAgent,
    recentFailures: recentFailures(),
  };
}

/** The path alone, never its query or fragment. */
function pathOnly(path: string): string {
  return path.split(/[?#]/, 1)[0] ?? "";
}

export function createBugReportMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: BugReportInput): Promise<BugReportCreated> =>
      createBugReport(
        organizationId(),
        {
          whatHappened: input.whatHappened.trim(),
          ...(input.expected.trim() ? { expected: input.expected.trim() } : {}),
          ...(input.pageUrl ? { pageUrl: pathOnly(input.pageUrl) } : {}),
          client: JSON.stringify(clientContext()),
          attachments: input.attachments,
        },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: bugReportKeys.all }),
  });
}
