import { createFileRoute } from "@tanstack/react-router";
import { ReportDetailPage } from "@/components/bug-reports/report-detail-page";

export const Route = createFileRoute("/_authed/_app/bug-reports/$reportId")({
  component: RouteComponent,
});

function RouteComponent() {
  const { reportId } = Route.useParams();
  return <ReportDetailPage reportId={reportId} scope="mine" />;
}
