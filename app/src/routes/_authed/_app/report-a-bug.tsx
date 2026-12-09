import { createFileRoute } from "@tanstack/react-router";
import { ReportBugPage } from "@/components/bug-reports/report-bug-page";
import { searchTextEntry } from "@/lib/search-text";

export const Route = createFileRoute("/_authed/_app/report-a-bug")({
  /* `from`: the page the person was on when they chose Report a bug, so the report can say where. */
  validateSearch: (search: Record<string, unknown>): { from?: string } =>
    searchTextEntry("from", search.from),
  component: RouteComponent,
});

function RouteComponent() {
  const { from } = Route.useSearch();
  return <ReportBugPage from={from} />;
}
