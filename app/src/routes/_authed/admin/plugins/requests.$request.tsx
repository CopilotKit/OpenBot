import { createFileRoute } from "@tanstack/react-router";
import { AccessRequestPage } from "@/components/plugins/access-request-page";

/** One connector request's own page, opened from a row of Connectors' Requests. */
export const Route = createFileRoute(
  "/_authed/admin/plugins/requests/$request",
)({
  component: AdminAccessRequestPage,
});

function AdminAccessRequestPage() {
  const { request } = Route.useParams();
  return <AccessRequestPage requestId={request} />;
}
