import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useEffect, useState } from "react";
import { IconBug, IconChevronRight, IconSearch } from "@/components/icons";
import {
  PageAddButton,
  PageEmpty,
  PageRows,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
  bugReportListPagesQueryOptions,
} from "@/lib/bug-reports/queries";
import {
  firstLine,
  reportDate,
  reportName,
  statusWords,
} from "@/lib/bug-reports/words";
import { FailureNotice } from "@/lib/load-failure";
import { SEARCH_MAX } from "@/lib/people/queries";

/**
 * A list of bug reports: the person's own (Your bug reports), or, in Admin, everyone's in the
 * organization. Each row is the report's first line, its number and date, and where it stands, and
 * opens the report.
 */
export function ReportListPage({ scope }: { scope: BugReportScope }) {
  const everyone = scope === "organization";
  const [search, setSearch] = useState("");
  // Debounced, so typing is one request rather than one per keystroke.
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  /*
   * A page at a time, newest first, with Show more, as Admin's People is. Admin's list is searched on
   * the server, so a report past the first page is found; a person's own list is short enough to read.
   */
  const list = useInfiniteQuery({
    ...bugReportListPagesQueryOptions(scope, everyone ? query : ""),
    // The rows already shown stay while a new search is asked, rather than the list going blank.
    placeholderData: keepPreviousData,
  });
  const reports = list.data?.pages.flatMap((page) => page.bugReports) ?? [];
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
      {/*
        The server's search: filtering what already arrived would only search the pages read so far.
        Shown once there is a report to search, or something typed.
      */}
      {everyone && (search || query || reports.length > 0) ? (
        <Input
          aria-label="Search bug reports"
          maxLength={SEARCH_MAX}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search by words, person or #number"
          value={search}
        />
      ) : null}
      {list.isPending ? null : list.error ? (
        <FailureNotice
          error={list.error}
          own="Couldn't load the bug reports. Try again in a moment."
        />
      ) : reports.length === 0 && everyone && query ? (
        <PageEmpty icon={IconSearch} title="No matches">
          {`No bug report matches "${query}". Clear the search to see them all.`}
        </PageEmpty>
      ) : reports.length === 0 ? (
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
          {reports.map((report, index) => (
            <Fragment key={report.id}>
              {index > 0 ? <Separator /> : null}
              <ReportRow everyone={everyone} report={report} />
            </Fragment>
          ))}
        </PageRows>
      )}
      {/* Only when the server says there is another page, as on Admin's People. */}
      {list.hasNextPage ? (
        <Button
          className="mt-4 self-start"
          disabled={list.isFetchingNextPage}
          onClick={() => list.fetchNextPage()}
          size="sm"
          variant="outline"
        >
          {list.isFetchingNextPage ? "Loading…" : "Show more"}
        </Button>
      ) : null}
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
