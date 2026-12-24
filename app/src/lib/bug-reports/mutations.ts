import { mutationOptions } from "@tanstack/react-query";
import { createBugReport } from "@/lib/api/generated/bug-reports/bug-reports";
import type { BugReport, BugReportClient } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { frontEndRelease } from "@/lib/desktop/problems";
import {
  type DesktopAppUpdate,
  desktopAppVersion,
  invokeDesktop,
} from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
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
 * What the app adds to a report itself: its version, whether it is the web app or OpenBot Desktop,
 * the browser (which names the computer's system), and its last failed requests by their request
 * ids. Never a body, a token or a query string (lib/bug-reports/recent-failures.ts).
 *
 * The version is the one the person sees beside their name (components/layout/openbot-version.tsx):
 * in a browser the web app's release, inside OpenBot Desktop the desktop app's own. The server adds
 * its own release and build to every report, so the web app's release inside Desktop is there too.
 * Found in dogfooding (11 Dec 2026): a report from OpenBot Desktop named the release of the OpenBot
 * it showed, never the desktop app's, so the version a person read off the window wasn't in it.
 */
export async function clientContext(): Promise<BugReportClient> {
  const inDesktop = desktopShell() !== null;
  const shown = inDesktop
    ? desktopAppVersion(
        await invokeDesktop<DesktopAppUpdate>("update_offer").catch(
          () => undefined,
        ),
      )
    : undefined;
  return {
    appVersion: (shown ?? frontEndRelease()).slice(0, 64),
    platform: inDesktop ? "desktop" : "web",
    userAgent: navigator.userAgent.slice(0, 512),
    recentFailures: recentFailures(),
  };
}

/** An app path alone, never its query or fragment, or nothing when it isn't one. */
export function pagePath(path: string | undefined): string | undefined {
  const bare = path?.split(/[?#]/, 1)[0]?.slice(0, 2048);
  return bare?.startsWith("/") ? bare : undefined;
}

/**
 * Send a report. It goes to CopilotKit and OpenBot keeps no copy, so there is no list to read again
 * afterwards. A send that fails says so, and the person sends it again.
 */
export function createBugReportMutationOptions() {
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
          client: await clientContext(),
          attachments: input.attachments,
        },
        { "Idempotency-Key": input.idempotencyKey },
        { fallback: FALLBACK },
      );
    },
  });
}
