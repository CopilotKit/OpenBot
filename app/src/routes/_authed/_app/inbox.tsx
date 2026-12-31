import { createFileRoute } from "@tanstack/react-router";
import { searchTextEntry } from "@/lib/search-text";

/**
 * Placeholder for Inbox's address, so the Chief of Staff's old addresses have somewhere to send
 * people in this branch. The Inbox page itself replaces this file.
 */
type InboxTab = "review" | "progress" | "done";
const TABS = new Set<string>(["review", "progress", "done"]);

export const Route = createFileRoute("/_authed/_app/inbox")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { tab?: InboxTab; entry?: string } => ({
    ...(typeof search.tab === "string" && TABS.has(search.tab)
      ? { tab: search.tab as InboxTab }
      : {}),
    ...searchTextEntry("entry", search.entry),
  }),
  component: () => null,
});
