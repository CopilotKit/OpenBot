import { createFileRoute } from "@tanstack/react-router";
import { ReportListPage } from "@/components/bug-reports/report-list-page";

export const Route = createFileRoute("/_authed/_app/bug-reports/")({
  component: () => <ReportListPage scope="mine" />,
});
