import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Fragment, useId, useMemo } from "react";
import { IconChevronDown } from "@/components/icons";
import { dayOf } from "@/components/settings-tools/inbox-card-parts";
import type { TaskListDay, TaskListEntry } from "@/lib/api/generated/model";
import {
  type HistoryView,
  historyEntries,
  historyGroups,
  historyQueryOptions,
} from "@/lib/inbox/history";
import { restoreEntryMutationOptions } from "@/lib/inbox/mutations";
import { HISTORY_WORDS } from "@/lib/inbox/words";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import { InboxRows } from "./inbox-rows";
import { InboxRow } from "./row";
import { TaskAct, taskAct } from "./row-acts";

const TITLES: Record<HistoryView, string> = {
  done: HISTORY_WORDS.done,
  dismissed: HISTORY_WORDS.dismissed,
};

const NOTHING: Record<HistoryView, string> = {
  done: HISTORY_WORDS.nothingDone,
  dismissed: HISTORY_WORDS.nothingDismissed,
};

/**
 * ONE PART OF INBOX'S HISTORY, under Done today: Done before today, or Dismissed. Folded until its
 * title is pressed (read only then), its rows under the person's own days, Load more for the next
 * page. A task done on an earlier day has Reopen; anything dismissed has Bring back to review, which
 * puts it back on For review where it was (restoreTaskListEntry).
 *
 * Whether it is open is the page's address (`history`), so a link (a Bot's read_history card) opens
 * it, and Back closes it.
 */
export function InboxHistory({
  view,
  open,
  today,
}: {
  view: HistoryView;
  open: boolean;
  /** The person's business day, from the list: Done leaves out today's, and days are said against it. */
  today: TaskListDay | null | undefined;
}) {
  const navigate = useNavigate();
  const id = useId();
  const read = useInfiniteQuery(historyQueryOptions(view, open));
  // Once it lands the list and what is open of the history read again (they share the list's keys).
  const restore = useMutation(restoreEntryMutationOptions(queryClient));
  const pages = read.data?.pages;
  const date = today?.date ?? pages?.[0]?.day.date;
  const title = TITLES[view];
  // Keep one window across days. A history of two entries every day for a year is long too.
  const { entries, days, headings } = useMemo(() => {
    const entries = historyEntries(view, pages, date);
    const days = new Map<string, string>();
    const headings = new Set<string>();
    for (const group of historyGroups(entries)) {
      const words = dayOf(group.day, date ?? null).words || title;
      const first = group.entries[0];
      if (first) headings.add(first.id);
      for (const item of group.entries) days.set(item.id, words);
    }
    return { entries, days, headings };
  }, [view, pages, date, title]);

  const toggle = () =>
    void navigate({
      to: "/inbox",
      search: open ? { tab: "done" } : { tab: "done", history: view },
      replace: true,
    });

  const act = (entry: TaskListEntry) => {
    if (view === "dismissed")
      return (
        <button
          aria-label={`${HISTORY_WORDS.restore} · ${entry.title}`}
          className="inbox-act"
          data-restore=""
          disabled={restore.isPending}
          onClick={() => restore.mutate(entry)}
          type="button"
        >
          {HISTORY_WORDS.restore}
        </button>
      );
    const task = taskAct(entry);
    return task ? <TaskAct act={task} entry={entry} /> : undefined;
  };

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="inbox-history"
      data-history={view}
    >
      <h2 className="inbox-subhead" id={`${id}-title`}>
        <button
          aria-controls={open ? `${id}-list` : undefined}
          aria-expanded={open}
          className="inbox-history-toggle"
          onClick={toggle}
          type="button"
        >
          <IconChevronDown aria-hidden="true" className="inbox-history-mark" />
          {open ? HISTORY_WORDS.hide(title) : title}
        </button>
      </h2>
      {open ? (
        <div id={`${id}-list`}>
          {read.error ? (
            <p className="inbox-note" role="alert">
              {failureSaid(read.error)}
            </p>
          ) : null}
          {restore.error ? (
            <p className="inbox-note" role="alert">
              {failureSaid(restore.error)}
            </p>
          ) : null}
          {read.isPending ? (
            <p aria-busy="true" className="inbox-note">
              {HISTORY_WORDS.loading}
            </p>
          ) : null}
          {pages && entries.length === 0 ? (
            <p className="inbox-empty">{NOTHING[view]}</p>
          ) : null}
          <InboxRows entries={entries} descriptions={days}>
            {(entry) => {
              const lane = act(entry);
              return (
                <Fragment key={entry.id}>
                  {headings.has(entry.id) ? (
                    <h3 className="inbox-subhead inbox-day-head">
                      {days.get(entry.id)}
                    </h3>
                  ) : null}
                  <InboxRow
                    day={today}
                    entry={entry}
                    expanded={false}
                    onCollapse={() => undefined}
                    onToggle={() => undefined}
                    {...(lane ? { act: lane } : {})}
                  />
                </Fragment>
              );
            }}
          </InboxRows>
          {read.hasNextPage ? (
            <button
              className="inbox-act inbox-history-more"
              disabled={read.isFetchingNextPage}
              onClick={() => void read.fetchNextPage()}
              type="button"
            >
              {read.isFetchingNextPage
                ? HISTORY_WORDS.loading
                : HISTORY_WORDS.more}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
