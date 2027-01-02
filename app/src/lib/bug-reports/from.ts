/**
 * THE PAGE A BUG REPORT SAYS IT HAPPENED ON: the page the person was on when they chose Report a
 * bug, its path alone (never its query), carried to the report's screen as `from` and sent as the
 * report's `pageUrl`. Report a bug itself is never it.
 *
 * Every way into Report a bug sets it through here, each from the page the person was looking at:
 * today's account menu and the search menu from the page under them; Settings, Help, from the page
 * of the app before Settings was opened, since Help is only the way to the report, not where the bug
 * was. Help once sent itself (`/settings/help`) as the page, so every report from the new design said
 * it happened in Help.
 */
export const REPORT_A_BUG = "/report-a-bug";

export function reportedFrom(pathname: string | null | undefined): {
  from?: string;
} {
  return pathname && pathname !== REPORT_A_BUG ? { from: pathname } : {};
}
