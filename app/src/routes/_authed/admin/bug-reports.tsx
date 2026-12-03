import { createFileRoute } from "@tanstack/react-router";
import { ReportListPage } from "@/components/bug-reports/report-list-page";

export const Route = createFileRoute("/_authed/admin/bug-reports")({
  component: () => <ReportListPage scope="organization" />,
});
