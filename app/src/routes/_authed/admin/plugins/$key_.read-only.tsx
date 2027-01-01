import { createFileRoute } from "@tanstack/react-router";
import { ReadOnlyReviewPage } from "@/components/manage/read-only-review-page";

/**
 * Making a connector read-only for everyone's Bots, or turning that off: the review of what it
 * changes, then one save. A page, so the review has an address and Back returns to the connector.
 * `$key_` opts it out of nesting under `$key.tsx`, so the connector page stays a page.
 */
export const Route = createFileRoute("/_authed/admin/plugins/$key_/read-only")({
  component: RouteComponent,
});

function RouteComponent() {
  const { key } = Route.useParams();
  return <ReadOnlyReviewPage pluginKey={key} />;
}
