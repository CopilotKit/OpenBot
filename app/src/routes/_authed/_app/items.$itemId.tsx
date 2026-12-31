import { createFileRoute } from "@tanstack/react-router";
import { ItemPage } from "@/components/items/item-page";

/**
 * Something a Bot found, on a page of its own (docs/proactivity.md, "Your Tasks list"): what it found,
 * where from, and the replies it suggests. The person's first reply starts its conversation.
 */
export const Route = createFileRoute("/_authed/_app/items/$itemId")({
  component: ItemRoute,
});

function ItemRoute() {
  const { itemId } = Route.useParams();
  return <ItemPage itemId={itemId} />;
}
