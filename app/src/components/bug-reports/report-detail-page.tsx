import { useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import { IconFileText, IconPhoto } from "@/components/icons";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { fileSize } from "@/lib/bug-reports/attachments";
import {
  type BugReportRecord,
  type BugReportScope,
  bugReportQueryOptions,
} from "@/lib/bug-reports/queries";
import { reportDate, reportName, statusWords } from "@/lib/bug-reports/words";
import { FailureNotice } from "@/lib/load-failure";

/**
 * One bug report: where it stands, what the person said, and the files they added. What OpenBot
 * attached itself is for the OpenBot team and isn't shown.
 */
export function ReportDetailPage({
  reportId,
  scope,
}: {
  reportId: string;
  scope: BugReportScope;
}) {
  const report = useQuery(bugReportQueryOptions(reportId));
  const everyone = scope === "organization";
  return (
    <PageShell
      backButton={
        everyone
          ? { label: "Bug reports", linkProps: { to: "/admin/bug-reports" } }
          : { label: "Your bug reports", linkProps: { to: "/bug-reports" } }
      }
      description={
        report.data
          ? `Reported ${reportDate(report.data.createdAt)}.`
          : undefined
      }
      title={report.data ? reportName(report.data.number) : "Bug report"}
    >
      {report.isPending ? null : report.error ? (
        <FailureNotice
          error={report.error}
          own="Couldn't load this bug report. Try again in a moment."
        />
      ) : (
        <ReportDetail everyone={everyone} report={report.data} />
      )}
    </PageShell>
  );
}

function ReportDetail({
  everyone,
  report,
}: {
  everyone: boolean;
  report: BugReportRecord;
}) {
  const who = report.reporter?.name ?? report.reporter?.email;
  const rows: { title: string; value: string }[] = [
    { title: "Status", value: statusWords(report.status) },
    ...(everyone && who ? [{ title: "Reported by", value: who }] : []),
    ...(report.pageUrl ? [{ title: "Page", value: report.pageUrl }] : []),
  ];
  const files = report.attachments ?? [];
  return (
    <>
      <PageRows>
        {rows.map((row, index) => (
          <Fragment key={row.title}>
            {index > 0 ? <Separator /> : null}
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{row.title}</ItemTitle>
              </ItemContent>
              <ItemActions className="min-w-0">
                <span className="truncate text-muted-foreground text-sm">
                  {row.value}
                </span>
              </ItemActions>
            </Item>
          </Fragment>
        ))}
      </PageRows>
      <PageSection title="What went wrong">
        <p className="mt-2 whitespace-pre-wrap break-words text-sm">
          {report.whatHappened}
        </p>
      </PageSection>
      {report.expected ? (
        <PageSection
          title={everyone ? "What they expected" : "What you expected"}
        >
          <p className="mt-2 whitespace-pre-wrap break-words text-sm">
            {report.expected}
          </p>
        </PageSection>
      ) : null}
      {files.length > 0 ? (
        <PageSection count={files.length} title="Files">
          <PageRows>
            {files.map((file, index) => (
              <Fragment key={file.id}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemMedia variant="icon">
                    {file.contentType.startsWith("image/") ? (
                      <IconPhoto />
                    ) : (
                      <IconFileText />
                    )}
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle className="break-all">{file.name}</ItemTitle>
                    <ItemDescription>{fileSize(file.bytes)}</ItemDescription>
                  </ItemContent>
                </Item>
              </Fragment>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
    </>
  );
}
