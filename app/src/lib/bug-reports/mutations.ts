import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { createBugReport } from "@/lib/api/generated/bug-reports/bug-reports";
import type { BugReport, BugReportClient } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { frontEndRelease } from "@/lib/desktop/problems";
import { desktopShell } from "@/lib/desktop/shell";
import { inBackground } from "@/lib/in-background";
import { bugReportKeys } from "./queries";
import { recentFailures } from "./recent-failures";

const FALLBACK = "Couldn't send the report. Try again.";

/** What a person fills in. Everything else a report carries is added here or by the server. */
export type BugReportInput = {
  whatHappened: string;
  expected: string;
  /** The app path they were on when they chose Report a bug. Sent without its query. */
  pageUrl: string | undefined;
  attachments: File[];
  /**
   * One key per report the person means to send: the same one when they press Send again after a
   * send that got no answer, so the server makes it once (`idempotencyKey()` in lib/api/request.ts).
   */
  idempotencyKey: string;
};

/**
 * What the app adds to a report itself: its own release, whether it is the web app or OpenBot
 * Desktop, the browser, and its last failed requests by their request ids. Never a body, a token or
 * a query string (lib/bug-reports/recent-failures.ts).
 */
export function clientContext(): BugReportClient {
  return {
    appVersion: frontEndRelease().slice(0, 64),
    platform: desktopShell() === null ? "web" : "desktop",
    userAgent: navigator.userAgent.slice(0, 512),
    recentFailures: recentFailures(),
  };
}

/** An app path alone, never its query or fragment, or nothing when it isn't one. */
export function pagePath(path: string | undefined): string | undefined {
  const bare = path?.split(/[?#]/, 1)[0]?.slice(0, 2048);
  return bare?.startsWith("/") ? bare : undefined;
}

export function createBugReportMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: BugReportInput): Promise<BugReport> => {
      const pageUrl = pagePath(input.pageUrl);
      const expected = input.expected.trim();
      return createBugReport(
        organizationId(),
        {
          whatHappened: input.whatHappened.trim(),
          ...(expected ? { expected } : {}),
          ...(pageUrl ? { pageUrl } : {}),
          client: clientContext(),
          attachments: input.attachments,
        },
        { "Idempotency-Key": input.idempotencyKey },
        { fallback: FALLBACK },
      );
    },
    // Sent when the server answers; the reports read again behind the screen.
    onSuccess: () =>
      inBackground(
        queryClient.invalidateQueries({ queryKey: bugReportKeys.all }),
      ),
  });
}
