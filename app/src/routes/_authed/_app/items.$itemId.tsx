import { createFileRoute, redirect } from "@tanstack/react-router";
import { ItemPage } from "@/components/items/item-page";
import { redesignOffered } from "./-redesign-old-address";

/**
 * Something a Bot found, on a page of its own (docs/proactivity.md, "Your Tasks list"): what it found,
 * where from, and the replies it suggests. The person's first reply starts its conversation.
 *
 * Where the new design is offered, an old address: the finding's own page in Inbox.
 */
export const Route = createFileRoute("/_authed/_app/items/$itemId")({
  beforeLoad: async ({ context, params }) => {
    if (await redesignOffered(context.queryClient))
      throw redirect({
        to: "/inbox/findings/$itemId",
        params: { itemId: params.itemId },
        replace: true,
      });
  },
  component: ItemRoute,
});

function ItemRoute() {
  const { itemId } = Route.useParams();
  return <ItemPage itemId={itemId} />;
}
