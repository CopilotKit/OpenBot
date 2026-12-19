import { createFileRoute } from "@tanstack/react-router";
import { ReportBugPage } from "@/components/bug-reports/report-bug-page";
import { searchTextEntry } from "@/lib/search-text";

export const Route = createFileRoute("/_authed/_app/report-a-bug")({
  /*
   * `from`: the page the person was on when they chose Report a bug, so the report can say where,
   * and the screen can take them back there. `at`: the reply it was chosen under, which that way
   * back lands on.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): { from?: string; at?: string } => ({
    ...searchTextEntry("from", search.from),
    ...searchTextEntry("at", search.at),
  }),
  component: RouteComponent,
});

function RouteComponent() {
  const { from, at } = Route.useSearch();
  return <ReportBugPage at={at} from={from} />;
}
