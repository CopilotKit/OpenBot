import { createFileRoute, redirect } from "@tanstack/react-router";
import { FindingPage } from "@/components/inbox/finding-page";
import { redesignQueryOptions } from "@/lib/deployment/queries";

/**
 * Something a Bot found, opened from Inbox on a page of its own (docs/proactivity.md, "Inbox"). In the new design
 * only; elsewhere it is the item's own page. Opening it starts nothing: only the person's own Work on
 * it, suggestion or reply does.
 */
export const Route = createFileRoute("/_authed/_app/inbox_/findings/$itemId")({
  beforeLoad: async ({ context, params }) => {
    const redesign = await context.queryClient
      .ensureQueryData(redesignQueryOptions())
      .catch(() => false);
    if (!redesign)
      throw redirect({
        to: "/items/$itemId",
        params: { itemId: params.itemId },
        replace: true,
      });
  },
  component: FindingRoute,
});

function FindingRoute() {
  const { itemId } = Route.useParams();
  return <FindingPage itemId={itemId} />;
}
