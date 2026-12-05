import { createFileRoute } from "@tanstack/react-router";
import { ReportDetailPage } from "@/components/bug-reports/report-detail-page";

export const Route = createFileRoute("/_authed/admin/bug-reports_/$reportId")({
  component: RouteComponent,
});

function RouteComponent() {
  const { reportId } = Route.useParams();
  return <ReportDetailPage reportId={reportId} scope="organization" />;
}
