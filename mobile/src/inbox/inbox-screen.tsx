import { Redirect, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { useEffect, useMemo, useRef, useState } from "react";
import { type FlatList, Pressable, View } from "react-native";
import { authClient } from "../auth";
import {
  cn,
  EmptyState,
  Notice,
  Refresh,
  Screen,
  ScreenList,
  Text,
} from "../components";
import { IconInbox } from "../icons";
import { PushRow, usePushSwitch } from "../push-switch";
import { HISTORY_WORDS, offYourList } from "../shared-copy/inbox-words";
import { useAnswering } from "../task-cards";
import { usePull } from "../use-pull";
import { useRedesign } from "../use-redesign";
import { useRedesignColors } from "../use-redesign-colors";
import {
  canDismiss,
  historyGroups,
  INBOX_TABS,
  type InboxEntry,
  type InboxTab,
  isTarget,
  placeOf,
  TARGET_FAILED,
  TARGET_GONE,
  tabLines,
  tabTotal,
} from "./inbox-model";
import { InboxRow } from "./inbox-row";
import type { HistoryView } from "./inbox-source";
import { InboxReview } from "./review";
import { UndoToast } from "./undo-toast";
import { useHistory, useInbox } from "./use-inbox";

/** One line of the list, in the order the screen shows them. */
type Row =
  | { kind: "subhead"; key: string; text: string; now?: boolean }
  | { kind: "entry"; key: string; entry: InboxEntry; view?: HistoryView }
  | { kind: "empty"; key: string; text: string }
  | { kind: "history"; key: string; view: HistoryView; open: boolean }
  | { kind: "more"; key: string; view?: HistoryView }
  | { kind: "note"; key: string; text: string };

const HISTORY_TITLES: Record<HistoryView, string> = {
  done: HISTORY_WORDS.done,
  dismissed: HISTORY_WORDS.dismissed,
};

/**
 * Inbox, the tab, in the new design: the work the person's Bots bring them, at the address Tasks had
 * (app/approvals.tsx), so every old link and notification opens here.
 *
 * Three tabs: For review (Now, then Today, then what was saved for Later), In progress, and Done today, each in the
 * server's own rank (./inbox-model.ts). Under Done today, everything done before and everything dismissed, a page at a
 * time, forever. A row's Review opens it in place on the card it is answered on; a swipe right does the same, a swipe
 * left dismisses it with Undo, and no swipe ever starts work.
 *
 * A link names a row (`itemId`, `requestId`): the Inbox reads page after page until it finds it, opens its tab,
 * scrolls to it, opens it and marks it in its Bot's finish, or says it isn't there any more.
 */
export function InboxScreen() {
  const params = useLocalSearchParams<{
    requestId?: string;
    itemId?: string;
    entryId?: string;
  }>();
  const target = useMemo(
    () => ({
      itemId: params.itemId,
      requestId: params.requestId,
      entryId: params.entryId,
    }),
    [params.itemId, params.requestId, params.entryId],
  );
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session);
  const redesign = useRedesign(signedIn);
  const inbox = useInbox({
    signedIn,
    redesign: redesign.on,
    served: redesign.inbox,
    requestsOn: redesign.requests,
    target,
  });
  const answering = useAnswering({
    refreshApprovals: inbox.records.approvals.refresh,
    refreshList: inbox.refresh,
  });
  const push = usePushSwitch(answering.setError);
  const pull = usePull(inbox.refresh);
  const [tab, setTab] = useState<InboxTab>("review");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [historyOpen, setHistoryOpen] = useState<Record<HistoryView, boolean>>({
    done: false,
    dismissed: false,
  });
  const done = useHistory("done", redesign.inbox, historyOpen.done);
  const dismissed = useHistory(
    "dismissed",
    redesign.inbox,
    historyOpen.dismissed,
  );
  const histories = { done, dismissed };
  const list = useRef<FlatList<Row>>(null);

  // The row a link names, once found: its tab, opened, and scrolled to once its row is drawn.
  const found = inbox.search.state === "found" ? inbox.search : null;
  const [arrived, setArrived] = useState<string | null>(null);
  useEffect(() => {
    if (!found || arrived === found.entry.id) return;
    const place = found.place;
    if (place) setTab(place === "later" ? "review" : place);
    setOpen((was) => new Set(was).add(found.entry.id));
    setArrived(found.entry.id);
  }, [found, arrived]);

  const toggle = (id: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const rows = (() => {
    const entry = (one: InboxEntry, view?: HistoryView): Row => ({
      kind: "entry",
      key: `${view ?? "list"}:${one.id}`,
      entry: one,
      ...(view ? { view } : {}),
    });
    const out: Row[] = tabLines(inbox.entries, tab, {
      loaded: inbox.loaded,
      laterCount: inbox.counts?.later,
    });
    if (inbox.more) out.push({ kind: "more", key: "more" });
    if (tab === "done")
      for (const view of ["done", "dismissed"] as const) {
        const history = histories[view];
        out.push({
          kind: "history",
          key: `history:${view}`,
          view,
          open: historyOpen[view],
        });
        if (!historyOpen[view]) continue;
        const today = inbox.day?.date ?? history.day?.date;
        // Done before today: today's are the tab itself.
        const shown =
          view === "done" && today
            ? history.entries.filter((one) => one.day !== today)
            : history.entries;
        if (history.error)
          out.push({ kind: "note", key: `error:${view}`, text: history.error });
        if (history.partial)
          out.push({
            kind: "note",
            key: `partial:${view}`,
            text:
              view === "done"
                ? HISTORY_WORDS.partialDone
                : HISTORY_WORDS.partialDismissed,
          });
        if (history.loaded && !shown.length)
          out.push({
            kind: "empty",
            key: `empty:${view}`,
            text:
              view === "done"
                ? HISTORY_WORDS.nothingDone
                : HISTORY_WORDS.nothingDismissed,
          });
        for (const group of historyGroups(shown, today ?? ""))
          out.push(
            {
              kind: "subhead",
              key: `h:${view}:${group.day}`,
              text: group.label,
            },
            ...group.entries.map((one) => entry(one, view)),
          );
        if (history.more) out.push({ kind: "more", key: `more:${view}`, view });
      }
    return out;
  })();

  // Scroll to the row a link named once it is drawn, once.
  const scrolled = useRef<string | null>(null);
  const targetIndex = found
    ? rows.findIndex(
        (row) =>
          row.kind === "entry" && !row.view && row.entry.id === found.entry.id,
      )
    : -1;
  const targetId = found?.entry.id ?? null;
  useEffect(() => {
    if (!targetId || targetIndex < 0 || scrolled.current === targetId) return;
    scrolled.current = targetId;
    const handle = setTimeout(
      () =>
        list.current?.scrollToIndex({
          index: targetIndex,
          viewPosition: 0.3,
          animated: true,
        }),
      0,
    );
    return () => clearTimeout(handle);
  }, [targetId, targetIndex]);

  if (!session && !isPending) return <Redirect href="/" />;

  const unavailable =
    inbox.search.state === "unavailable"
      ? inbox.search.reason === "gone"
        ? TARGET_GONE
        : TARGET_FAILED
      : "";
  const problem = answering.error || inbox.error || inbox.listError;
  const reviewCount = tabTotal("review", inbox.counts);

  const hasFocus = (one: InboxEntry) => isTarget(one, target);
  const renderEntry = (one: InboxEntry, view?: HistoryView) => {
    const expanded = open.has(one.id);
    const request = redesign.requests ? inbox.requestOf(one) : undefined;
    const dismissible = !view && canDismiss(one, redesign.inbox);
    const dismiss = () => void inbox.dismiss(one);
    return (
      <View className="px-1.5">
        <InboxRow
          entry={one}
          day={inbox.day ?? histories[view ?? "done"].day}
          expanded={expanded}
          focused={hasFocus(one)}
          onToggle={() => toggle(one.id)}
          {...(dismissible ? { onDismiss: dismiss } : {})}
          review={
            view === "dismissed" ? (
              <Button
                size="sm"
                variant="secondary"
                className="self-start"
                isDisabled={!redesign.inbox}
                onPress={() => {
                  void inbox.restore(one).then((back) => {
                    if (back) void dismissed.refresh();
                  });
                }}
              >
                {HISTORY_WORDS.restore}
              </Button>
            ) : (
              <InboxReview
                entry={one}
                approvals={inbox.records.approvals.data}
                items={inbox.records.items.data}
                answering={answering}
                {...(dismissible ? { onDismissItem: dismiss } : {})}
                {...(request &&
                placeOf(one) !== "progress" &&
                placeOf(one) !== "done"
                  ? {
                      later: {
                        saved: placeOf(one) === "later",
                        onPress: () =>
                          void inbox.later(one, placeOf(one) === "later"),
                      },
                    }
                  : {})}
              />
            )
          }
        />
      </View>
    );
  };

  return (
    <Screen>
      <ScreenList
        ref={list}
        keyboardAware
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="pb-24"
        refreshControl={
          <Refresh refreshing={pull.refreshing} onRefresh={pull.onRefresh} />
        }
        data={rows}
        keyExtractor={(row) => row.key}
        extraData={`${answering.key}:${[...open].join(",")}:${inbox.records.approvals.updatedAt}:${inbox.records.items.updatedAt}`}
        onScrollToIndexFailed={(info) => {
          // Rows are drawn as they come near: go near it first, then to it.
          list.current?.scrollToOffset({
            offset: info.averageItemLength * info.index,
            animated: false,
          });
          setTimeout(
            () =>
              list.current?.scrollToIndex({
                index: info.index,
                viewPosition: 0.3,
                animated: true,
              }),
            50,
          );
        }}
        ListHeaderComponent={
          <View>
            <Tabs tab={tab} onChange={setTab} reviewCount={reviewCount} />
            {tab === "review"
              ? inbox.unavailable.map((bot) => (
                  <View className="px-4 pb-2" key={bot.botId}>
                    <Notice
                      details={false}
                      message={`${offYourList(bot.items, bot.botName)}. ${bot.sentence}`}
                      tone="info"
                    />
                  </View>
                ))
              : null}
            {inbox.search.state === "searching" ? (
              <View className="px-4 pb-2">
                <Notice message="Looking for it in your Inbox…" tone="info" />
              </View>
            ) : null}
            {unavailable ? (
              <View className="px-4 pb-2">
                <Notice message={unavailable} />
              </View>
            ) : null}
            {problem ? (
              <View className="px-4 pb-2">
                <Notice message={problem} />
              </View>
            ) : null}
            {push.on === false ? (
              <PushRow title="Allow notifications" push={push} />
            ) : null}
          </View>
        }
        ListEmptyComponent={
          inbox.loaded ? undefined : (
            <EmptyState icon={IconInbox} title="Loading your Inbox" />
          )
        }
        renderItem={({ item: row }) => {
          if (row.kind === "subhead")
            return <Subhead text={row.text} now={row.now} />;
          if (row.kind === "empty")
            return (
              <Text tone="muted" className="px-4 py-3 text-[13px]">
                {row.text}
              </Text>
            );
          if (row.kind === "note")
            return (
              <Text
                tone="muted"
                className="px-4 pb-2 text-[13px] leading-[18px]"
              >
                {row.text}
              </Text>
            );
          if (row.kind === "more") {
            const source = row.view ? histories[row.view] : inbox;
            return (
              <View className="items-center px-4 py-3">
                <Button
                  size="sm"
                  variant="ghost"
                  isDisabled={source.loadingMore}
                  onPress={source.loadMore}
                >
                  {source.loadingMore
                    ? HISTORY_WORDS.loading
                    : HISTORY_WORDS.more}
                </Button>
                {row.view ? null : (
                  <Text tone="muted" className="text-[13px]">
                    Showing the first {inbox.entries.length}. There are more.
                  </Text>
                )}
              </View>
            );
          }
          if (row.kind === "history")
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: row.open }}
                onPress={() =>
                  setHistoryOpen((was) => ({
                    ...was,
                    [row.view]: !was[row.view],
                  }))
                }
                className="mt-7 min-h-11 justify-center px-4 active:opacity-60"
              >
                <Text className="font-medium text-[13px] text-muted">
                  {row.open
                    ? HISTORY_WORDS.hide(HISTORY_TITLES[row.view])
                    : HISTORY_TITLES[row.view]}
                </Text>
              </Pressable>
            );
          return renderEntry(row.entry, row.view);
        }}
      />
      {inbox.dismissal ? (
        <UndoToast
          key={inbox.dismissal.entry.id}
          onUndo={() => void inbox.undo()}
          onClose={() => void inbox.settle()}
        />
      ) : null}
    </Screen>
  );
}

/**
 * The three tabs, as the design draws them on a phone: across the full width, each growing to share what's left and
 * its words centred (the design's `flex:auto`), 18 apart, words at 13, the one chosen underlined (2), For review with
 * its count in a small muted pill. Tabs to a screen reader, each with whether it is chosen.
 */
export function Tabs({
  tab,
  onChange,
  reviewCount,
}: {
  tab: InboxTab;
  onChange: (tab: InboxTab) => void;
  reviewCount: number | null;
}) {
  return (
    <View
      accessibilityRole="tablist"
      className="mx-[18px] flex-row gap-[18px] border-b border-border"
    >
      {INBOX_TABS.map(({ tab: one, label }) => {
        const chosen = one === tab;
        const count = one === "review" && reviewCount ? reviewCount : null;
        return (
          <Pressable
            key={one}
            accessibilityRole="tab"
            accessibilityState={{ selected: chosen }}
            accessibilityLabel={count ? `${label}, ${count}` : label}
            onPress={() => onChange(one)}
            className={cn(
              "min-h-11 grow flex-row items-center justify-center gap-[5px] border-b-2",
              chosen ? "border-foreground" : "border-transparent",
            )}
          >
            <Text
              className={cn(
                "font-medium text-[13px]",
                chosen ? "text-foreground" : "text-muted",
              )}
            >
              {label}
            </Text>
            {count ? (
              <View className="min-w-[17px] items-center rounded-full bg-fill px-1">
                <Text
                  tone="muted"
                  className="font-medium text-[11px] leading-[17px]"
                >
                  {count > 99 ? "99+" : count}
                </Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * A subhead in the list (Now, Today, Later, a day): 13, quiet, in line with the rows' orbs (18 in), 16 above and 2
 * below as the design spaces it; Now with its 6-point dot.
 */
export function Subhead({
  text,
  now = false,
}: {
  text: string;
  now?: boolean | undefined;
}) {
  // The design's subhead colour where the new design's colours are; else the scheme's muted.
  const muted = useRedesignColors()?.["muted-foreground"];
  return (
    <View className="mx-[18px] mt-4 mb-0.5 min-h-5 flex-row items-center gap-2">
      {now ? <View className="size-1.5 rounded-full bg-warning" /> : null}
      <Text
        accessibilityRole="header"
        style={muted ? { color: muted } : undefined}
        className={cn("font-medium text-[13px]", !muted && "text-muted")}
      >
        {text}
      </Text>
    </View>
  );
}
