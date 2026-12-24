import { createFileRoute } from "@tanstack/react-router";
import { HostTokenPage } from "@/components/manage/host-token-page";

/** `$key_` opts this route out of nesting under `$key.tsx`, so the app's page stays a page. */
export const Route = createFileRoute("/_authed/admin/plugins/$key_/host-token")(
  { component: RouteComponent },
);

function RouteComponent() {
  const { key } = Route.useParams();
  return <HostTokenPage pluginKey={key} />;
}
