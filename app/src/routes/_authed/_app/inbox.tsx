import {
  createFileRoute,
  redirect,
  retainSearchParams,
} from "@tanstack/react-router";
import { InboxPage } from "@/components/inbox/inbox-page";
import { useInboxSwipeFrame } from "@/components/inbox/swipe-frame";
import { redesignQueryOptions } from "@/lib/deployment/queries";
import type { HistoryView } from "@/lib/inbox/history";
import { type InboxTab, parseTab } from "@/lib/inbox/model";
import { inboxCountQueryOptions } from "@/lib/inbox/queries";
import { loadFirstScreen } from "@/lib/route-data";
import { searchTextEntry } from "@/lib/search-text";

type InboxSearch = {
  tab?: Exclude<InboxTab, "review">;
  /** The part of the history open under Done today: Done before today, or Dismissed. */
  history?: HistoryView;
  entry?: string;
  fromChat?: string;
  fromBot?: string;
};

/**
 * Inbox: everything the person's Bots wait on them for, across every Bot (docs/proactivity.md, "Inbox"). In the new
 * design only; elsewhere All tasks is where it is. Opening it reads the list and starts nothing.
 *
 * `tab`: For review (none), In progress (`progress`), Done today (`done`). `history`, under Done today:
 * the part of the history open, Done before today (`done`) or Dismissed (`dismissed`). `entry`: a row a link
 * opened the page on, opened in place. `fromChat` and `fromBot`: the conversation and the Bot whose
 * Tasks tab opened it, for its Back (`InboxOrigin`); kept while the tabs change.
 */
export const Route = createFileRoute("/_authed/_app/inbox")({
  validateSearch: (search: Record<string, unknown>): InboxSearch => {
    const tab = parseTab(search.tab);
    const history =
      tab === "done" &&
      (search.history === "done" || search.history === "dismissed")
        ? search.history
        : undefined;
    return {
      ...(tab === "review" ? {} : { tab }),
      ...(history ? { history } : {}),
      ...searchTextEntry("entry", search.entry),
      ...searchTextEntry("fromChat", search.fromChat),
      ...searchTextEntry("fromBot", search.fromBot),
    };
  },
  search: { middlewares: [retainSearchParams(["fromChat", "fromBot"])] },
  beforeLoad: async ({ context, search }) => {
    const redesign = await context.queryClient
      .ensureQueryData(redesignQueryOptions())
      .catch(() => false);
    if (!redesign)
      throw redirect({
        to: "/chief-of-staff/tasks",
        search: search.entry ? { entry: search.entry } : {},
        replace: true,
      });
  },
  // Only the list: never the Chief of Staff's own read, whose set-up can start a look.
  loader: ({ context }) =>
    loadFirstScreen(context.queryClient, [inboxCountQueryOptions()]),
  component: InboxRoute,
});

function InboxRoute() {
  const { tab, entry, history } = Route.useSearch();
  // On a phone each row is in the phone's swipe row.
  const frame = useInboxSwipeFrame();
  return (
    <InboxPage
      tab={tab ?? "review"}
      {...(history ? { history } : {})}
      {...(entry ? { entry } : {})}
      {...(frame ? { frame } : {})}
    />
  );
}
