import { Redirect, router, Stack } from "expo-router";
import { useState } from "react";
import { Pressable, View } from "react-native";
import type { TaskListDay } from "../api/generated/model";
import { authClient } from "../auth";
import {
  BotOrb,
  LoadMore,
  Notice,
  Screen,
  ScreenList,
  SearchField,
  Text,
} from "../components";
import { searchable } from "../conversation-search";
import { headerActions } from "../header";
import { IconSearch } from "../icons";
import { useRedesign } from "../use-redesign";
import { holderOf, type InboxEntry, rowMeta } from "./inbox-model";
import {
  findInInbox,
  foundHref,
  SEARCH_INBOX,
  SEARCH_WORDS,
} from "./inbox-search-model";
import { Subhead } from "./subhead";
import { useInbox } from "./use-inbox";

/** The search's own address, over the tabs (app/inbox-search.tsx). */
export const INBOX_SEARCH_HREF = "/inbox-search" as const;

/**
 * Search at the end of the Inbox's bar, as the design's Inbox bar ends in it (`panelSearch`): on iOS a bar button item
 * with SF Symbols' magnifier, set in the bar's glass; on Android an icon button in the toolbar. Drawn by the Inbox
 * itself (./inbox-screen.tsx), so it is there on the tab and where a notification opens Inbox over the tabs.
 */
export function InboxSearchHeader() {
  return (
    <Stack.Screen
      options={headerActions([
        {
          label: SEARCH_INBOX,
          sf: "magnifyingglass",
          icon: IconSearch,
          onPress: () => router.push(INBOX_SEARCH_HREF),
        },
      ])}
    />
  );
}

/**
 * The Inbox's search, a screen of its own: the field, focused as it opens, and the Inbox's rows whose title holds what
 * is typed, under the tab each is in (./inbox-search-model.ts). Rows are the Inbox's own list, read as the Inbox reads
 * it (./use-inbox.ts); while the server has more, Load more reads the next page, so a row past the first is found too.
 */
export function InboxSearchScreen() {
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session);
  const redesign = useRedesign(signedIn);
  const inbox = useInbox({
    signedIn,
    redesign: redesign.on,
    served: redesign.inbox,
    requestsOn: redesign.requests,
    target: {},
  });
  if (!session && !isPending) return <Redirect href="/" />;
  return (
    <InboxSearch
      entries={inbox.entries}
      day={inbox.day}
      loaded={inbox.loaded}
      more={inbox.more}
      loadingMore={inbox.loadingMore}
      onLoadMore={inbox.loadMore}
      problem={inbox.listError}
    />
  );
}

/** One line of the search's list. */
type Line =
  | { kind: "subhead"; key: string; text: string }
  | { kind: "entry"; key: string; entry: InboxEntry };

export function InboxSearch({
  entries,
  day,
  loaded,
  more,
  loadingMore,
  onLoadMore,
  problem,
}: {
  entries: readonly InboxEntry[];
  day: Pick<TaskListDay, "date" | "timeZone"> | null | undefined;
  /** The list's first page is in: until then, nothing is said not to match. */
  loaded: boolean;
  more: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  problem?: string;
}) {
  const [query, setQuery] = useState("");
  const found = findInInbox(entries, query);
  const lines: Line[] = found.flatMap((group) => [
    { kind: "subhead" as const, key: `h:${group.tab}`, text: group.label },
    ...group.entries.map((entry) => ({
      kind: "entry" as const,
      key: `${group.tab}:${entry.id}`,
      entry,
    })),
  ]);
  const typed = query.trim().length > 0;
  // Nothing typed: nothing said. Too little: how much to type. Once the list is read and nothing holds it: so.
  const said = !typed
    ? null
    : !searchable(query)
      ? SEARCH_WORDS.tooShort
      : loaded && !found.length
        ? SEARCH_WORDS.nothing
        : null;
  return (
    <Screen>
      <View className="px-4 pt-2 pb-2">
        <SearchField
          value={query}
          onChangeText={setQuery}
          placeholder={SEARCH_INBOX}
          autoFocus
        />
      </View>
      <ScreenList
        keyboardAware
        className="flex-1"
        contentContainerClassName="pb-24"
        data={lines}
        keyExtractor={(line) => line.key}
        ListHeaderComponent={
          problem ? (
            <View className="px-4 pb-2">
              <Notice message={problem} />
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          said ? (
            <Text tone="muted" className="px-[18px] py-3 text-[13px]">
              {said}
            </Text>
          ) : undefined
        }
        ListFooterComponent={
          typed ? (
            <LoadMore more={more} loading={loadingMore} onPress={onLoadMore} />
          ) : undefined
        }
        renderItem={({ item: line }) =>
          line.kind === "subhead" ? (
            <Subhead text={line.text} />
          ) : (
            <FoundRow entry={line.entry} day={day} />
          )
        }
      />
    </Screen>
  );
}

/**
 * A found row, drawn as the Inbox draws its rows on a phone (./inbox-row.tsx): the holding Bot's orb (22), the title
 * (15, two lines at most) over "Bot · 10:51 AM". Pressed, it opens the row's conversation, or the Inbox on the row
 * where it has none.
 */
function FoundRow({
  entry,
  day,
}: {
  entry: InboxEntry;
  day: Pick<TaskListDay, "date" | "timeZone"> | null | undefined;
}) {
  const holder = holderOf(entry);
  const meta = rowMeta(entry, day);
  return (
    <View className="px-1.5">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={entry.title}
        accessibilityHint={meta || undefined}
        onPress={() => router.push(foundHref(entry))}
        className="min-h-[66px] flex-row items-center gap-2.5 rounded-md py-2 pr-1.5 pl-3 active:bg-fill"
      >
        <BotOrb
          seed={holder?.avatarSeed || null}
          finish={holder?.finish}
          name={holder?.name ?? "Bot"}
          size={22}
        />
        <View className="flex-1 gap-0.5">
          <Text
            numberOfLines={2}
            className="font-medium text-[15px] leading-[22px] tracking-[-0.2px]"
          >
            {entry.title}
          </Text>
          {meta ? (
            <Text
              tone="muted"
              numberOfLines={1}
              className="text-[13px] leading-[18px]"
            >
              {meta}
            </Text>
          ) : null}
        </View>
      </Pressable>
    </View>
  );
}
