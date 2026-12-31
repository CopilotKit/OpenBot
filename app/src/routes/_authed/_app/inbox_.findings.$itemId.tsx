import { createFileRoute } from "@tanstack/react-router";

/**
 * Placeholder for one finding's page in Inbox, so a found item's old address has somewhere to send
 * people in this branch. The Inbox page itself replaces this file.
 */
export const Route = createFileRoute("/_authed/_app/inbox_/findings/$itemId")({
  component: () => null,
});
