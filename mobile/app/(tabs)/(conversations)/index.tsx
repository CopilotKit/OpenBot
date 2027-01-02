import { router, Stack, useIsFocused } from "expo-router";
import { Button } from "heroui-native/button";
import { useEffect, useMemo, useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useCSSVariable, withUniwind } from "uniwind";
import { type ConversationSummary, ORGANIZATION_ID } from "../../../src/api";
import { updateConversation } from "../../../src/api/generated/conversations/conversations";
import { getCompanySignIn } from "../../../src/api/generated/people/people";
import {
  authClient,
  openInSystemBrowser,
  renewHostedSignIn,
} from "../../../src/auth";
import { orderedChats } from "../../../src/chat-list-order";
import { HELD_OUT, linkButtons } from "../../../src/company-sign-in";
import { companySignInTicket } from "../../../src/company-sign-in-ticket";
import {
  ConversationRow,
  EmptyState,
  IconButton,
  LoadMore,
  Notice,
  Refresh,
  Screen,
  ScreenList,
  SearchField,
} from "../../../src/components";
import {
  SEARCH_SETTLE_MS,
  searchable,
  searchText,
} from "../../../src/conversation-search";
import { TabHeading, useTabRoot } from "../../../src/header";
import { useTopRoom } from "../../../src/hiding-header";
import { homeView } from "../../../src/home-view";
import {
  IconBuilding,
  IconEdit,
  IconMessages,
  IconSearch,
} from "../../../src/icons";
import { linkCompanyAccount, onCompanyLinked } from "../../../src/link-company";
import { newSubthreadHref } from "../../../src/main-chat/new-subthread";
import { shownConversation } from "../../../src/on-screen";
import { openInPane } from "../../../src/open-conversation";
import { onOrganizationGone } from "../../../src/organization-gone";
import { PushRow, usePushSwitch } from "../../../src/push-switch";
import { KINDS, queries } from "../../../src/queries";
import {
  readAgain,
  readAllAgain,
  writePinned,
} from "../../../src/query-client";
import {
  onRenewalNeedsClick,
  onRenewed,
  renewOnce,
} from "../../../src/renewal";
import { SEARCH_HINTS } from "../../../src/shared-copy/search-covers";
import { mentionsUnread, unseen } from "../../../src/shared-copy/unread";
import { SubthreadList } from "../../../src/subthreads/list";
import { scopeTitle, shownScope } from "../../../src/subthreads/scope";
import { ScopeSheet } from "../../../src/subthreads/scope-sheet";
import {
  scopeBelongsTo,
  showSubthreadsFrom,
  useSubthreadScope,
} from "../../../src/subthreads/use-scope";
import { useLoad } from "../../../src/use-load";
import { useLoadPages } from "../../../src/use-load-pages";
import { useNewestPages } from "../../../src/use-newest-pages";
import { usePickableBots } from "../../../src/use-pickable-bots";
import { usePull } from "../../../src/use-pull";
import { useRedesign } from "../../../src/use-redesign";
import { useSettled } from "../../../src/use-settled";
import { shortWhen } from "../../../src/when";
import { WIDE } from "../../../src/wide";
import { Conversation } from "../../conversation";

/** The two panes side by side, clear of the display's edges: the tab bar's rail, and the status bar's side. */
const Panes = withUniwind(SafeAreaView);

/**
 * Home: the person's conversations, newest first, each with the Bot it is with. Search sits under
 * the title, as the platform's own lists have it, and a new conversation is the + in the header.
 * Somebody in no organization, or held out of the one they work in, sees only the way forward.
 *
 * On a big screen (iPhone Duo open) the list is a column, as the desktop app's, with the conversation
 * open beside it: the one picked, or the newest. Folded shut on one, it stays open on the outer display.
 */
export default function Conversations() {
  const { data: session } = authClient.useSession();
  const [foreground, muted] = useCSSVariable([
    "--color-foreground",
    "--color-muted",
  ]) as (string | undefined)[];
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const push = usePushSwitch(setError);
  // The conversation picked to read beside the list on a big screen.
  const [picked, setPicked] = useState<string | null>(null);
  // iPhone Duo open: the list and a conversation side by side.
  const wide = useWindowDimensions().width >= WIDE;
  const focused = useIsFocused();
  const top = useTopRoom();
  // The person's organizations and the one they work in; picking another reads everything below again.
  const organizations = useLoad(queries.organizations(), Boolean(session));
  const workingIn = organizations.data?.currentId;
  // The conversation picked beside the list is the last person's, or the last organization's. The older pages read by
  // hand go with what the phone held for them (./src/newest-pages.ts).
  useEffect(() => {
    setPicked(null);
    // Whose subthreads are shown is the last person's choice, or among the last organization's Bots: All Bots again.
    // A Bot chosen before the tab knew who and where (the Bots tab, an old link) stays.
    if (session?.user.id && workingIn)
      scopeBelongsTo(`${session.user.id} ${workingIn}`);
  }, [session?.user.id, workingIn]);
  const inNone =
    homeView(Boolean(session), organizations.error) === "in-no-organization";
  /*
   * Whether the organization they work in holds them out until they sign in through their company, and the providers
   * that let them. Answered even while it holds them out; read again wherever they work now.
   */
  const companySignIn = useLoad(
    {
      queryKey: ["companySignIn"],
      queryFn: () => getCompanySignIn(ORGANIZATION_ID, "me"),
    },
    Boolean(session) && !inNone,
  );
  const view = homeView(
    Boolean(session),
    organizations.error,
    companySignIn.data,
  );
  const working = Boolean(session) && view === "working";
  // The new design's Subthreads list (src/subthreads), where the server offers it; else the Chats list as it was.
  const redesign = useRedesign(Boolean(session));
  // The Bots, for each conversation's orb and names, and the new design's title: whose subthreads are shown.
  const bots = useLoad(queries.bots(), working);
  // In the new design, whose subthreads are shown, All Bots or one Bot, chosen from the title (src/subthreads/scope.ts).
  const chosenScope = useSubthreadScope();
  // The chooser's Bots: every Bot picker's (src/use-pickable-bots.ts), in the person's own order, none hidden.
  const shownBots = usePickableBots(bots.data, redesign, working);
  const scope = redesign.on ? shownScope(chosenScope, shownBots) : null;
  const [choosingScope, setChoosingScope] = useState(false);
  const scopeName = scopeTitle(scope, shownBots);
  // The tab's bar: its title, New chat, and in the new design Home at its start (src/header.tsx). In the new design
  // its title chooses whose subthreads are shown, and New subthread is there at All Bots only: a Bot's own heads its
  // list (src/subthreads/bot-header.tsx).
  const bar = useTabRoot(
    "(conversations)",
    redesign.on && scope
      ? []
      : [
          {
            label: redesign.on ? "New subthread" : "New chat",
            sf: "square.and.pencil",
            icon: IconEdit,
            // In the new design, pick the Bot, then a blank subthread with it (src/main-chat/new-subthread.ts).
            onPress: () =>
              router.push(
                redesign.on ? newSubthreadHref() : "/new-conversation",
              ),
          },
        ],
    {
      title: scopeName,
      label: "Show subthreads from",
      ...(scope
        ? { hint: `Showing ${scopeName}. Choose a different Bot.` }
        : {}),
      onPress: () => setChoosingScope(true),
    },
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const [firstSubthread, setFirstSubthread] = useState<string | null>(null);
  // The newest 100, and 100 more with each Older chats. A chat's activity reads the newest 100 again, never the rest.
  const conversations = useNewestPages(
    queries.conversationPages(),
    working && !redesign.on,
  );
  /*
   * A search asks the server, which searches the whole history (names and recent messages), a page at a time, once
   * the typing settles. One character isn't searched: it matches nearly everything.
   */
  const searching = query.trim().length > 0;
  const settledQuery = useSettled(query, SEARCH_SETTLE_MS);
  const settled = searchText(settledQuery) === searchText(query);
  const search = useLoadPages(
    queries.conversationSearch(settledQuery),
    working && !redesign.on && searchable(settledQuery),
  );
  const { refresh: refreshOrganizations } = organizations;
  // A hosted OpenBot's sign-in the phone couldn't renew by itself: "Sign in again" opens it.
  const [renewal, setRenewal] = useState<string | null>(null);
  useEffect(() => onRenewalNeedsClick(setRenewal), []);
  // Renewed under something the person did: the offer goes, and what was refused meanwhile is read again.
  useEffect(
    () =>
      onRenewed(() => {
        setRenewal(null);
        readAllAgain();
      }),
    [],
  );
  // Back from linking the company account by OpenBot's deep link: the company sign-in is read again.
  const { refresh: refreshCompanySignIn } = companySignIn;
  useEffect(
    () =>
      onCompanyLinked(() => {
        void refreshOrganizations();
        void refreshCompanySignIn();
      }),
    [refreshOrganizations, refreshCompanySignIn],
  );
  // The organization they work in went away while the app was open: everything follows the one they work in now.
  useEffect(
    () =>
      onOrganizationGone(() => {
        void refreshOrganizations();
      }),
    [refreshOrganizations],
  );
  const pull = usePull(
    searching ? search.refresh : conversations.refresh,
    organizations.refresh,
  );
  const chats = useMemo(
    () => conversations.data && orderedChats(conversations.data),
    [conversations.data],
  );
  // Beside the list, the conversation picked, or else the first in the Chats list. New chat starts its conversation there too.
  const open =
    picked ?? (redesign.on ? firstSubthread : chats?.[0]?.id) ?? null;
  const { readNewest } = conversations;
  useEffect(
    () =>
      wide
        ? openInPane((channelId) => {
            setPicked(channelId);
            // A conversation New chat just started is listed, and marked, at once.
            void readNewest();
          })
        : undefined,
    [wide, readNewest],
  );
  // Folded shut with a conversation picked beside the list: it stays open, on the phone's own screen. Opened
  // again on it, it goes back beside the list.
  const wasWide = useRef(wide);
  const foldedOpen = useRef<string | null>(null);
  useEffect(() => {
    if (wasWide.current && !wide && focused && picked) {
      router.push({ pathname: "/conversation", params: { channelId: picked } });
      foldedOpen.current = picked;
    } else if (!wasWide.current && wide && foldedOpen.current) {
      if (shownConversation() === foldedOpen.current && router.canGoBack())
        router.back();
      foldedOpen.current = null;
    }
    wasWide.current = wide;
  }, [wide, focused, picked]);
  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Couldn't do that. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  const byId = useMemo(
    () => new Map((bots.data ?? []).map((bot) => [bot.id, bot])),
    [bots.data],
  );
  /*
   * The chats, or what the server found for the search. The matches answer what is in the box or aren't shown: while
   * the typing settles, or the first page is on its way, the list says it is searching, never "No matches".
   */
  const found = useMemo(
    () =>
      searching && settled && search.data
        ? orderedChats(search.data)
        : undefined,
    [searching, settled, search.data],
  );
  const listed: readonly ConversationSummary[] = searching
    ? (found ?? [])
    : (chats ?? []);
  const searchState = !searching
    ? undefined
    : !searchable(query)
      ? "too-short"
      : !settled || (!search.data && !search.error)
        ? "searching"
        : search.error && !search.data
          ? "failed"
          : "answered";

  if (view === "held-out" || view === "in-no-organization") {
    return (
      <Screen className="justify-center px-6">
        <EmptyState
          icon={IconBuilding}
          title={
            view === "held-out"
              ? "Sign in through your company"
              : "You aren't in an organization"
          }
          description={
            view === "held-out" ? HELD_OUT : (organizations.error ?? undefined)
          }
          action={
            <View className="w-full gap-2">
              <Notice message={error} />
              {view === "held-out" ? (
                linkButtons(companySignIn.data?.providers ?? []).map((link) => (
                  <Button
                    key={link.providerId}
                    isDisabled={busy}
                    onPress={() => {
                      void act(async () => {
                        /*
                         * A single-use ticket, asked for on this tap and opened at once in the system browser, which
                         * signs in through the company's provider as this person. Back here, the company sign-in is
                         * read again: `met` says whether it took.
                         */
                        await linkCompanyAccount(link.providerId, {
                          ticket: companySignInTicket,
                          open: openInSystemBrowser,
                        });
                        await refreshOrganizations();
                        await companySignIn.refresh();
                      });
                    }}
                  >
                    {link.title}
                  </Button>
                ))
              ) : (
                <Button
                  isDisabled={busy || organizations.pending}
                  onPress={() => void organizations.refresh()}
                >
                  Try again
                </Button>
              )}
              <Button variant="ghost" onPress={() => router.push("/account")}>
                Your account
              </Button>
            </View>
          }
        />
      </Screen>
    );
  }

  const problem =
    error ||
    organizations.error ||
    (redesign.on
      ? undefined
      : searching
        ? search.error
        : conversations.error) ||
    undefined;
  const notices =
    problem || renewal || push.again ? (
      <View>
        {problem || renewal ? (
          <View className="gap-2 px-4 pt-2 pb-2">
            <Notice message={problem} />
            {renewal ? (
              <Notice
                tone="warning"
                message="Your sign-in needs renewing before you can do that."
                action={
                  <Button
                    size="sm"
                    variant="outline"
                    isDisabled={busy}
                    className="self-start"
                    onPress={() => {
                      void act(async () => {
                        await renewOnce(() => renewHostedSignIn(renewal));
                        setRenewal(null);
                        // Everything a read was refused meanwhile; refused again, it offers this again.
                        readAllAgain();
                      });
                    }}
                  >
                    Sign in again
                  </Button>
                }
              />
            ) : null}
          </View>
        ) : null}
        {push.again ? (
          <PushRow title="Turn notifications on again" push={push} />
        ) : null}
      </View>
    ) : undefined;
  const list = redesign.on ? (
    <SubthreadList
      offer={redesign}
      botId={scope}
      working={working}
      wide={wide}
      open={open}
      onOpen={(channelId) =>
        wide
          ? setPicked(channelId)
          : router.push({ pathname: "/conversation", params: { channelId } })
      }
      onFirst={setFirstSubthread}
      query={settledQuery}
      searchOpen={searchOpen || searching}
      setError={setError}
      notices={notices}
      refreshOrganizations={organizations.refresh}
    />
  ) : (
    <ScreenList
      className="flex-1"
      data={listed}
      keyExtractor={(item) => item.id}
      contentInsetAdjustmentBehavior="automatic"
      // Room under the header for the first chat, and under the last one. A column's search field has its own.
      contentContainerClassName={wide ? "pt-1 pb-6" : "pt-5 pb-6"}
      keyboardDismissMode="on-drag"
      refreshControl={
        <Refresh refreshing={pull.refreshing} onRefresh={pull.onRefresh} />
      }
      ListHeaderComponent={notices}
      renderItem={({ item }) => {
        const withBots = item.botIds.map((id) => {
          const bot = byId.get(id);
          return {
            id,
            name: bot?.name ?? "Bot",
            seed: bot?.avatarSeed ?? null,
            finish: bot?.finish,
          };
        });
        // The one rule every app keeps (shared-copy/unread.ts); the conversation open beside the list never is.
        const unread = !(wide && item.id === open) && unseen(item);
        return (
          <ConversationRow
            name={item.name}
            bots={withBots}
            lastMessage={item.lastMessage ?? item.summary}
            when={shortWhen(item.lastMessageAt ?? item.createdAt)}
            unread={unread}
            mentions={wide && item.id === open ? 0 : mentionsUnread(item)}
            working={Boolean(item.busy) || item.work.length > 0}
            selected={wide && item.id === open}
            pinned={item.pinned}
            onSetPinned={(pinned) => {
              // A pin is its own small change: it goes even while another action runs, and doesn't hold that one's buttons.
              setError("");
              void (async () => {
                try {
                  const saved = await updateConversation(
                    ORGANIZATION_ID,
                    item.id,
                    { pinned },
                  );
                  const now = saved.pinned ?? pinned;
                  conversations.patch((items) =>
                    items.map((chat) =>
                      chat.id === item.id ? { ...chat, pinned: now } : chat,
                    ),
                  );
                  // A search's matches show it at once too, ahead of their read again.
                  writePinned([...KINDS.conversations, "search"], item.id, now);
                  readAgain(
                    [...KINDS.conversations, "list"],
                    [...KINDS.conversations, "search"],
                  );
                } catch (failure) {
                  setError(
                    failure instanceof Error
                      ? failure.message
                      : pinned
                        ? "Couldn't pin that chat. Try again."
                        : "Couldn't unpin that chat. Try again.",
                  );
                }
              })();
            }}
            onPress={() =>
              wide
                ? setPicked(item.id)
                : router.push({
                    pathname: "/conversation",
                    params: { channelId: item.id },
                  })
            }
          />
        );
      }}
      // The next page of matches as the person nears the end of those shown.
      onEndReached={
        searchState === "answered" && search.more
          ? () => void search.loadMore()
          : undefined
      }
      onEndReachedThreshold={0.5}
      ListEmptyComponent={
        searchState === "too-short" ? (
          <EmptyState
            icon={IconSearch}
            title="Keep typing"
            description="Type at least 2 characters to search all your chats."
          />
        ) : searchState === "searching" ? (
          <EmptyState icon={IconSearch} title="Searching…" />
        ) : searchState === "failed" ? undefined : searchState ===
          "answered" ? (
          <EmptyState
            icon={IconSearch}
            title="No matches"
            description={`No chat has “${searchText(query)}” in its name or recent messages.`}
          />
        ) : conversations.data ? (
          <EmptyState
            icon={IconMessages}
            title="No chats yet"
            description="Start one with the + button."
          />
        ) : undefined
      }
      ListFooterComponent={
        searching ? (
          searchState === "answered" ? (
            <LoadMore
              more={search.more}
              loading={search.loadingMore}
              onPress={() => void search.loadMore()}
            />
          ) : undefined
        ) : conversations.more ? (
          <View className="px-4 py-4">
            <Button
              variant="outline"
              isDisabled={conversations.loadingMore}
              onPress={() => void conversations.loadMore()}
            >
              {conversations.loadingMore ? "Loading…" : "Older chats"}
            </Button>
          </View>
        ) : undefined
      }
    />
  );

  // The title's choices: All Bots, then the person's Bots in their own order.
  const scopeSheet = redesign.on ? (
    <ScopeSheet
      open={choosingScope}
      bots={shownBots ?? []}
      chosen={scope}
      onPick={(botId) => {
        setChoosingScope(false);
        setPicked(null);
        showSubthreadsFrom(botId);
      }}
      onClose={() => setChoosingScope(false)}
    />
  ) : null;

  if (wide)
    return (
      <Screen>
        {/* Each pane heads itself, as on the desktop app: the list its title, New chat and search; the
         * conversation its Bots. The tab's own bar steps aside. */}
        <Stack.Screen options={{ headerShown: false }} />
        <Panes edges={["left", "right"]} className="flex-1 flex-row">
          <View
            className="w-84 border-border border-r"
            style={{ paddingTop: top }}
          >
            <View className="flex-row items-center justify-between gap-2 px-4 pt-2 pb-3">
              {redesign.on ? (
                <TabHeading
                  title={scopeName}
                  chooser={{
                    title: scopeName,
                    label: "Show subthreads from",
                    onPress: () => setChoosingScope(true),
                  }}
                />
              ) : (
                <TabHeading title="Chats" />
              )}
              {redesign.on && scope ? null : (
                <IconButton
                  icon={IconEdit}
                  label={redesign.on ? "New subthread" : "New chat"}
                  onPress={() =>
                    router.push(
                      redesign.on ? newSubthreadHref() : "/new-conversation",
                    )
                  }
                />
              )}
            </View>
            <View className="px-4 pb-2">
              <SearchField
                value={query}
                onChangeText={setQuery}
                placeholder={
                  redesign.on ? SEARCH_HINTS.everything : "Search chats"
                }
              />
            </View>
            {list}
          </View>
          <View className="flex-1">
            {open ? <Conversation key={open} channelId={open} inPane /> : null}
          </View>
        </Panes>
        {scopeSheet}
      </Screen>
    );

  return (
    <Screen>
      <Stack.Screen
        options={{
          // Shown again after a big screen's panes, which head themselves.
          headerShown: true,
          // Search is a button in the header beside New chat, each platform's own: on iOS 26 the bar's search
          // button, which opens the field in place; on Android the toolbar's search icon.
          headerSearchBarOptions: {
            placeholder: redesign.on ? SEARCH_HINTS.everything : "Search chats",
            // Android draws its search icon and field in its own gray, which a dark page hides: the text color here.
            headerIconColor: foreground,
            textColor: foreground,
            hintTextColor: muted,
            placement: "integratedButton",
            onChangeText: (event) => setQuery(event.nativeEvent.text),
            // Open, even empty, the search offers its Show only choices, Shared and Archived (src/subthreads/list.tsx).
            onFocus: () => setSearchOpen(true),
            onCancelButtonPress: () => {
              setQuery("");
              setSearchOpen(false);
            },
            onClose: () => {
              setQuery("");
              setSearchOpen(false);
            },
          },
          ...bar,
        }}
      />
      {list}
      {scopeSheet}
    </Screen>
  );
}
