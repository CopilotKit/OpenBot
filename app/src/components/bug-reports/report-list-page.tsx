import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { IconBug, IconChevronRight } from "@/components/icons";
import {
  PageAddButton,
  PageEmpty,
  PageRows,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  type BugReportRecord,
  type BugReportScope,
  bugReportListQueryOptions,
} from "@/lib/bug-reports/queries";
import {
  firstLine,
  reportDate,
  reportName,
  statusWords,
} from "@/lib/bug-reports/words";
import { FailureNotice } from "@/lib/load-failure";

/**
 * A list of bug reports: the person's own (Your bug reports), or, in Admin, everyone's in the
 * organization. Each row is the report's first line, its number and date, and where it stands, and
 * opens the report.
 */
export function ReportListPage({ scope }: { scope: BugReportScope }) {
  const reports = useQuery(bugReportListQueryOptions(scope));
  const everyone = scope === "organization";
  return (
    <PageShell
      action={
        everyone ? undefined : (
          <PageAddButton link={{ to: "/report-a-bug" }}>
            Report a bug
          </PageAddButton>
        )
      }
      description={
        everyone
          ? "See the bugs people in this organization reported, and where each one stands."
          : "See the bugs you've reported, and where each one stands."
      }
      title={everyone ? "Bug reports" : "Your bug reports"}
    >
      {reports.isPending ? null : reports.error ? (
        <FailureNotice
          error={reports.error}
          own="Couldn't load the bug reports. Try again in a moment."
        />
      ) : reports.data.length === 0 ? (
        <PageEmpty
          action={
            everyone ? undefined : (
              <Button
                render={(props) => <Link {...props} to="/report-a-bug" />}
                size="sm"
                variant="outline"
              >
                Report a bug
              </Button>
            )
          }
          icon={IconBug}
          title="No bug reports yet"
        >
          {everyone
            ? "Bugs people report with Report a bug appear here."
            : "Bugs you report with Report a bug appear here."}
        </PageEmpty>
      ) : (
        <PageRows>
          {reports.data.map((report, index) => (
            <Fragment key={report.id}>
              {index > 0 ? <Separator /> : null}
              <ReportRow everyone={everyone} report={report} />
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageShell>
  );
}

function ReportRow({
  everyone,
  report,
}: {
  everyone: boolean;
  report: BugReportRecord;
}) {
  const who = everyone
    ? (report.reporter?.name ?? report.reporter?.email)
    : null;
  return (
    <Item
      render={
        everyone ? (
          <Link
            params={{ reportId: report.id }}
            to="/admin/bug-reports/$reportId"
          />
        ) : (
          <Link params={{ reportId: report.id }} to="/bug-reports/$reportId" />
        )
      }
      size="sm"
    >
      <ItemContent>
        {/* One line, cut short: `line-clamp-1` gives way to the title's own `flex` and wraps. */}
        <ItemTitle className="block truncate">
          {firstLine(report.whatHappened)}
        </ItemTitle>
        <ItemDescription>
          {[reportName(report.number), who, reportDate(report.createdAt)]
            .filter(Boolean)
            .join(" · ")}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <span className="text-muted-foreground text-sm">
          {statusWords(report.status)}
        </span>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}
