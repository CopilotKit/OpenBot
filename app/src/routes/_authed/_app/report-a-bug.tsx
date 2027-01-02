import { createFileRoute } from "@tanstack/react-router";
import { ReportBugPage } from "@/components/bug-reports/report-bug-page";
import { searchTextEntry } from "@/lib/search-text";

export const Route = createFileRoute("/_authed/_app/report-a-bug")({
  /*
   * `from`: the page the person was on when they chose Report a bug, so the report can say where,
   * and the screen can take them back there. `at`: the reply it was chosen under, which that way
   * back lands on. `back`: where the screen goes back to when that is not `from`: Settings, Help,
   * whose report says the page before Settings and whose Cancel goes back to Help.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): { from?: string; at?: string; back?: string } => ({
    ...searchTextEntry("from", search.from),
    ...searchTextEntry("at", search.at),
    ...searchTextEntry("back", search.back),
  }),
  component: RouteComponent,
});

function RouteComponent() {
  const { from, at, back } = Route.useSearch();
  return <ReportBugPage at={at} back={back} from={from} />;
}
