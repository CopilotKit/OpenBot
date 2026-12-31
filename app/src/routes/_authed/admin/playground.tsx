import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * The old address of New UI component, which was a page of its own called Playground. Bookmarks and
 * the cards in old messages still open it, so it leads there with whatever its address carried.
 */
export const Route = createFileRoute("/_authed/admin/playground")({
  beforeLoad: ({ location }) => {
    throw redirect({
      to: "/admin/components/new",
      search: location.search as never,
      hash: location.hash,
      replace: true,
    });
  },
});
