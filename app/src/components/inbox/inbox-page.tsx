import { offYourList } from "@openbot/shared/inbox-words";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { HeadSearchButton } from "@/components/navigation/head-search-button";
import { InboxOrigin } from "@/components/planning/inbox-origin";
import { useProactivityOff } from "@/components/suggestions/proactive-panel";
import { SCROLL_ROOT } from "@/hooks/use-scroll-parent";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { openBotMaker } from "@/lib/bot-maker";
import { showInChat } from "@/lib/channels/show-in-chat";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { HISTORY_VIEWS, type HistoryView } from "@/lib/inbox/history";
import {
  dismissable,
  INBOX_TABS,
  type InboxTab,
  inboxTitle,
  nextFocus,
  rowAction,
  TAB_EMPTY,
  TAB_NAMES,
} from "@/lib/inbox/model";
import {
  bringBackMutationOptions,
  dismissEntry,
  dismissEntryMutationOptions,
  restoreEntryMutationOptions,
} from "@/lib/inbox/mutations";
import { useInbox } from "@/lib/inbox/queries";
import { keepsPlace } from "@/lib/list-place";
import { failureSaid } from "@/lib/load-failure";
import { entryPlace } from "@/lib/tasks-list/place";
import { queryClient } from "@/query-client";
import { CheckNow, InboxOptions } from "./header-controls";
import { InboxHistory } from "./history";
import { InboxRows } from "./inbox-rows";
import { InboxRow, type InboxSwipeActions } from "./row";
import { handoffBot, TaskAct, taskAct } from "./row-acts";
import { UndoBar } from "./undo-bar";
import { useUndo } from "./use-undo";

/** A phone's swipe row (A7), wrapped round each row where the shell hands one in. */
export type InboxRowFrame = (
  row: ReactNode,
  actions: InboxSwipeActions,
) => ReactNode;

/**
 * INBOX: everything the person's Bots are waiting on them for, across every Bot, in the server's
 * order. For review (Now, then Today, then what they saved for Later), In progress and Done today.
 *
 * Opening it reads; it never starts anything. Review and Answer open a row in place; a finding opens
 * on its own page; Dismiss takes a finding or a question off For review with Undo on a bar at the
 * foot (6.5 s, Cmd+Z or Ctrl+Z), and focus moves to the next row, else the one before, else the tab.
 */
export function InboxPage({
  tab,
  history,
  entry: openedEntry,
  frame,
}: {
  tab: InboxTab;
  /** The part of the history open under Done today, if any. */
  history?: HistoryView;
  /** A row a link opened the page on: opened in place and put in view. */
  entry?: string;
  frame?: InboxRowFrame;
}) {
  const navigate = useNavigate();
  const inbox = useInbox({ receipts: true });
  const off = useProactivityOff();
  // A Bot the server names, said by the one rule: the coordinator's is the checks across Bots.
  const listed = useListedBot();
  // Whether the person has a Bot at all: the rail reads the same list.
  const noBots = useQuery({
    ...agentListQueryOptions(),
    select: (bots) => bots.length === 0,
  }).data;
  const [expanded, setExpanded] = useState<string | null>(openedEntry ?? null);
  /** Rows dismissed while the server has no Undo of its own: sent when the bar closes. */
  const [held, setHeld] = useState<ReadonlySet<string>>(new Set());
  const dismiss = useMutation(dismissEntryMutationOptions(queryClient));
  const restore = useMutation(restoreEntryMutationOptions(queryClient));
  const bringBack = useMutation(bringBackMutationOptions(queryClient));
  const undo = useUndo<TaskListEntry>();
  const page = useRef<HTMLElement>(null);
  const tabRefs = useRef<Partial<Record<InboxTab, HTMLButtonElement | null>>>(
    {},
  );
  /** Where focus goes once the list has drawn again: a row's key, or the active tab. */
  const focusNext = useRef<{ key: string | null } | null>(null);

  useEffect(() => {
    const before = document.title;
    document.title = inboxTitle();
    return () => {
      document.title = before;
    };
  }, []);

  useEffect(() => {
    if (openedEntry) setExpanded(openedEntry);
  }, [openedEntry]);

  const { lists } = inbox;
  const { now, today, laterRows, rows, keys } = useMemo(() => {
    const visible = (items: TaskListEntry[]) =>
      held.size ? items.filter((entry) => !held.has(entry.id)) : items;
    const now = visible(lists.now);
    const today = visible(lists.today);
    const laterRows = visible(lists.later);
    const rows =
      tab === "review"
        ? [...now, ...today]
        : visible(tab === "progress" ? lists.progress : lists.done);
    const keys = (tab === "review" ? [...rows, ...laterRows] : rows).map(
      (entry) => entry.id,
    );
    return { now, today, laterRows, rows, keys };
  }, [lists, held, tab]);

  // Put the row a link opened in view, once it is drawn.
  const scrolled = useRef<string | null>(null);
  useEffect(() => {
    if (!openedEntry) {
      scrolled.current = null;
      return;
    }
    if (scrolled.current === openedEntry || !keys.includes(openedEntry)) return;
    // On a cold link the route and entries can both arrive before the stylesheet. Scrolling
    // then moves the document, leaving the Inbox at the top once its own scrollbar takes over.
    const body = page.current?.querySelector<HTMLElement>(".inbox-body");
    if (!body) return;
    const reveal = () => {
      const row = rowElement(body, openedEntry);
      // A retained reply can be mounted before the virtualizer places its row.
      if (
        !row ||
        row.closest('ol[aria-busy="true"]') ||
        getComputedStyle(body).overflowY === "visible"
      )
        return;
      scrolled.current = openedEntry;
      resized?.disconnect();
      added?.disconnect();
      row.scrollIntoView?.({ block: "center" });
    };
    const resized =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reveal);
    const added =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(reveal);
    resized?.observe(body);
    added?.observe(body, {
      childList: true,
      subtree: true,
      attributeFilter: ["aria-busy"],
    });
    reveal();
    return () => {
      resized?.disconnect();
      added?.disconnect();
    };
  }, [keys, openedEntry]);

  // Focus after a row left: the next row, else the one before, else the active tab.
  useLayoutEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    const row = target.key ? rowElement(page.current, target.key) : null;
    const control = row?.querySelector<HTMLElement>(
      ".inbox-review-toggle, .inbox-row-main",
    );
    if (control) control.focus({ preventScroll: false });
    else tabRefs.current[tab]?.focus();
  });

  const forReview = inbox.forReview;
  const tabCounts: Record<InboxTab, number | undefined> = {
    review: forReview ?? undefined,
    progress: inbox.counts?.beingHandled,
    done: inbox.counts?.done,
  };

  const take = (entry: TaskListEntry) => {
    const after = new Set(keys.filter((key) => key !== entry.id));
    focusNext.current = { key: nextFocus(keys, entry.id, after) };
    if (expanded === entry.id) setExpanded(null);
    if (inbox.offers.restore) {
      dismiss.mutate({ entry, inboxServed: inbox.offers.inbox });
      undo.offer({
        value: entry,
        undo: () => {
          restore.mutate(entry, {
            onSuccess: () => {
              focusNext.current = { key: entry.id };
            },
          });
        },
      });
      return;
    }
    // No Undo on this server: the row goes now, and the dismissal is sent when the bar closes.
    setHeld((set) => new Set(set).add(entry.id));
    undo.offer({
      value: entry,
      undo: () => {
        setHeld((set) => {
          const next = new Set(set);
          next.delete(entry.id);
          return next;
        });
        focusNext.current = { key: entry.id };
      },
      settle: () => {
        dismissEntry(entry)
          .catch(() => undefined)
          .finally(() => {
            void queryClient.invalidateQueries({ queryKey: ["tasks-list"] });
            setHeld((set) => {
              const next = new Set(set);
              next.delete(entry.id);
              return next;
            });
          });
      },
    });
  };

  const toggle = (entry: TaskListEntry, byKey: boolean) => {
    const action = rowAction(entry);
    if (!action.expands) {
      const handoff = handoffBot(entry);
      if (entry.kind === "item" && entry.sourceId)
        void navigate({
          to: "/inbox/findings/$itemId",
          params: { itemId: entry.sourceId },
        });
      else if (handoff)
        void navigate({
          to: "/bots/$agentId/activity",
          params: { agentId: handoff.id },
        });
      else {
        const place = entryPlace(entry);
        if (place?.kind === "conversation") {
          /*
           * Its conversation, taken to the card it is about and marked, as the entry's link does
           * everywhere else it is listed (`PlaceLink`): before, a press on the row opened the
           * conversation at its end, wherever the approval's card was.
           */
          if (place.approvalId)
            showInChat(place.channelId, {
              messageId: null,
              approvalId: place.approvalId,
            });
          void navigate({
            to: "/channel/$channelId",
            params: { channelId: place.channelId },
          });
        }
      }
      return;
    }
    const opening = expanded !== entry.id;
    setExpanded(opening ? entry.id : null);
    if (opening && byKey)
      requestAnimationFrame(() => {
        rowElement(page.current, entry.id)
          ?.querySelector<HTMLElement>(".inbox-answer-focus")
          ?.focus();
      });
  };

  const collapse = (entry: TaskListEntry) => {
    setExpanded(null);
    requestAnimationFrame(() => {
      rowElement(page.current, entry.id)
        ?.querySelector<HTMLElement>(".inbox-review-toggle")
        ?.focus();
    });
  };

  const drawRow = (entry: TaskListEntry, inReview: boolean) => {
    const lane = taskAct(entry);
    return (
      <InboxRow
        {...(lane ? { act: <TaskAct act={lane} entry={entry} /> } : {})}
        day={inbox.list.data?.day}
        entry={entry}
        expanded={expanded === entry.id}
        {...(frame ? { frame } : {})}
        key={entry.id}
        onCollapse={() => collapse(entry)}
        {...(inReview && dismissable(entry, inbox.offers.inbox)
          ? { onDismiss: () => take(entry) }
          : {})}
        request={inbox.requestOf.get(entry.id)}
        closed={inbox.closedOf.get(entry.id)}
        onToggle={(byKey) => toggle(entry, byKey)}
      />
    );
  };

  const loading = inbox.list.isPending;
  const failed = inbox.list.error;
  const empty =
    !loading &&
    !failed &&
    rows.length === 0 &&
    !(tab === "review" && laterRows.length > 0);
  const actionError = dismiss.error ?? restore.error ?? bringBack.error;

  // A region of the frame's one main landmark (redesign-shell/frame.tsx), never a main of its own.
  return (
    <section
      aria-labelledby="inbox-title"
      className="inbox-page"
      data-inbox-page=""
      data-undo={undo.shown ? "" : undefined}
      ref={page}
    >
      {/* The design's `.inboxBar`: Back at its start, Search OpenBot at its end (`panelSearch`). */}
      <div className="inbox-bar">
        <InboxOrigin />
        <HeadSearchButton />
      </div>
      <header className="inbox-heading">
        <h1 id="inbox-title" tabIndex={-1}>
          Inbox
        </h1>
        <span className="inbox-heading-space" />
        <CheckNow zone={inbox.list.data?.day?.timeZone} />
        <InboxOptions />
      </header>
      <div className="inbox-body" {...SCROLL_ROOT} {...keepsPlace("inbox")}>
        {/* biome-ignore lint/a11y/useSemanticElements: pressed buttons that pick a view, as the design names them; a fieldset is a form's. */}
        <div aria-label="Inbox status" className="inbox-tabs" role="group">
          {INBOX_TABS.map((one) => (
            <button
              aria-label={`${TAB_NAMES[one]} ${tabCounts[one] ?? ""}`.trim()}
              aria-pressed={one === tab}
              key={one}
              onClick={() =>
                void navigate({
                  to: "/inbox",
                  search: one === "review" ? {} : { tab: one },
                  replace: true,
                })
              }
              ref={(node) => {
                tabRefs.current[one] = node;
              }}
              type="button"
            >
              {TAB_NAMES[one]}
              {one === "review" ? (
                <span aria-hidden="true" className="inbox-count">
                  {forReview ? String(forReview) : ""}
                </span>
              ) : null}
            </button>
          ))}
        </div>
        {failed ? (
          <p className="inbox-note" role="alert">
            {failureSaid(failed)}
          </p>
        ) : null}
        {actionError ? (
          <p className="inbox-note" role="alert">
            {failureSaid(actionError)}
          </p>
        ) : null}
        {tab === "review" && inbox.unavailable.length > 0 ? (
          // Bots the person can no longer use: their items left the list. Said once, in place, in the
          // Inbox's note style; the server's sentence says why and who to ask.
          <ul aria-label="Bots you can no longer use" className="inbox-lost">
            {inbox.unavailable.map((bot) => (
              <li
                className="inbox-note"
                data-reason={bot.reason}
                data-slot="unavailable-bot"
                key={bot.botId}
              >
                <strong>
                  {offYourList(bot.items, listed.from(bot.botId, bot.botName))}
                </strong>{" "}
                {bot.sentence}
              </li>
            ))}
          </ul>
        ) : null}
        {loading ? (
          <p aria-busy="true" className="inbox-note">
            Loading…
          </p>
        ) : null}
        {tab === "review" && off ? (
          // Proactivity off for the person: no Bot checks or raises anything until it is back on.
          <p
            className="inbox-note"
            data-off-by={off}
            data-slot="proactivity-off"
          >
            {off === "admin"
              ? "Your admin turned proactive checks off for all Bots."
              : "Proactive checks are off for all Bots."}{" "}
            {off === "admin" ? null : (
              <Link to="/settings/notifications">Notification settings</Link>
            )}
          </p>
        ) : null}
        {empty ? (
          tab === "review" && noBots ? (
            // No Bots yet: nothing can wait on the person until one is made or shared with them.
            <div className="inbox-empty" data-empty="no-bots">
              <p>
                Make a Bot, or start using one shared with you, and it joins
                here.
              </p>
              {/* New Bot opens over the Inbox, as from every other place the new design draws it
                  (new-bot-entry-points.test.ts); focus comes back here when it closes. */}
              <button
                className="inbox-act"
                data-new-bot=""
                onClick={(event) =>
                  openBotMaker({ opener: event.currentTarget })
                }
                type="button"
              >
                New Bot
              </button>
            </div>
          ) : tab === "review" ? (
            <div className="inbox-empty" data-empty="caught-up">
              <p>{TAB_EMPTY[tab]}</p>
              <CheckNow inWords zone={inbox.list.data?.day?.timeZone} />
            </div>
          ) : (
            <p className="inbox-empty">{TAB_EMPTY[tab]}</p>
          )
        ) : null}
        {tab === "review" ? (
          <>
            {now.length > 0 ? (
              <section aria-labelledby="inbox-now-title">
                <h2 className="inbox-subhead" data-now="" id="inbox-now-title">
                  Now
                </h2>
                <InboxRows entries={now} expanded={expanded}>
                  {(one) => drawRow(one, true)}
                </InboxRows>
              </section>
            ) : null}
            {today.length > 0 ? (
              <section
                aria-labelledby={
                  now.length > 0 ? "inbox-today-title" : undefined
                }
              >
                {now.length > 0 ? (
                  <h2 className="inbox-subhead" id="inbox-today-title">
                    Today
                  </h2>
                ) : null}
                <InboxRows entries={today} expanded={expanded}>
                  {(one) => drawRow(one, true)}
                </InboxRows>
              </section>
            ) : null}
            {laterRows.length > 0 ? (
              <section
                aria-labelledby="inbox-later-title"
                className="inbox-later"
              >
                <h2 className="inbox-subhead" id="inbox-later-title">
                  Later <span>{laterRows.length}</span>
                </h2>
                <InboxRows entries={laterRows} expanded={expanded}>
                  {(one) => {
                    const request = inbox.requestOf.get(one.id);
                    return (
                      <div className="inbox-later-row" key={one.id}>
                        {drawRow(one, false)}
                        {request ? (
                          <button
                            aria-label={`Bring back · ${one.title}`}
                            className="inbox-act"
                            disabled={bringBack.isPending}
                            onClick={() => bringBack.mutate(request)}
                            type="button"
                          >
                            Bring back
                          </button>
                        ) : null}
                      </div>
                    );
                  }}
                </InboxRows>
              </section>
            ) : null}
          </>
        ) : (
          <InboxRows entries={rows} expanded={expanded}>
            {(one) => drawRow(one, false)}
          </InboxRows>
        )}
        {tab === "done" && inbox.offers.inbox
          ? // What came before: done before today and dismissed, where this server keeps them.
            HISTORY_VIEWS.map((view) => (
              <InboxHistory
                key={view}
                open={history === view}
                today={inbox.list.data?.day}
                view={view}
              />
            ))
          : null}
      </div>
      {undo.shown ? (
        <UndoBar
          onClose={undo.dismissBar}
          onHold={undo.hold}
          onUndo={undo.undo}
          title={undo.shown.value.title}
        />
      ) : null}
    </section>
  );
}

function rowElement(root: HTMLElement | null, key: string): HTMLElement | null {
  return (
    root?.querySelector<HTMLElement>(
      `article[data-entry-key="${CSS.escape(key)}"]`,
    ) ?? null
  );
}
