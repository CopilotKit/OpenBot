import { router, Stack, useIsFocused } from "expo-router";
import { Button } from "heroui-native/button";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useCSSVariable, withUniwind } from "uniwind";
import {
  type ConversationSummary,
  everyBot,
  ORGANIZATION_ID,
  organizationChoices,
} from "../../../src/api";
import { listConversations } from "../../../src/api/generated/conversations/conversations";
import { getCompanySignIn } from "../../../src/api/generated/people/people";
import {
  authClient,
  openInSystemBrowser,
  renewHostedSignIn,
} from "../../../src/auth";
import { HELD_OUT, linkButtons } from "../../../src/company-sign-in";
import { companySignInTicket } from "../../../src/company-sign-in-ticket";
import {
  ConversationRow,
  EmptyState,
  IconButton,
  Notice,
  Refresh,
  Screen,
  ScreenList,
  SearchField,
} from "../../../src/components";
import { TabHeading, tabRoot } from "../../../src/header";
import { useTopRoom } from "../../../src/hiding-header";
import { homeView } from "../../../src/home-view";
import { IconBuilding, IconEdit, IconMessages } from "../../../src/icons";
import { linkCompanyAccount, onCompanyLinked } from "../../../src/link-company";
import { shownConversation } from "../../../src/on-screen";
import { openInPane } from "../../../src/open-conversation";
import { onOrganizationGone } from "../../../src/organization-gone";
import { onRenewalNeedsClick } from "../../../src/renewal";
import { useLoad } from "../../../src/use-load";
import { usePull } from "../../../src/use-pull";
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
  const [older, setOlder] = useState<ConversationSummary[]>([]);
  const [olderCursor, setOlderCursor] = useState<string | null | undefined>();
  // The conversation picked to read beside the list on a big screen.
  const [picked, setPicked] = useState<string | null>(null);
  // iPhone Duo open: the list and a conversation side by side.
  const wide = useWindowDimensions().width >= WIDE;
  const focused = useIsFocused();
  const top = useTopRoom();
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload for whoever is signed in now, not the previous person
  useEffect(() => {
    setOlder([]);
    setOlderCursor(undefined);
    setPicked(null);
  }, [session?.user.id]);
  // The person's organizations and the one they work in; picking another reads everything below again.
  const loadOrganizations = useCallback(() => organizationChoices(), []);
  const organizations = useLoad(loadOrganizations, Boolean(session), {
    keep: true,
  });
  const workingIn = organizations.data?.currentId;
  // The older conversations already loaded are the other organization's once the person works in another.
  // biome-ignore lint/correctness/useExhaustiveDependencies: start the list again for the organization worked in now
  useEffect(() => {
    setOlder([]);
    setOlderCursor(undefined);
    setPicked(null);
  }, [workingIn]);
  const inNone =
    homeView(Boolean(session), organizations.error) === "in-no-organization";
  /*
   * Whether the organization they work in holds them out until they sign in through their company, and the providers
   * that let them. Answered even while it holds them out; read again wherever they work now.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again for whoever is signed in now, and wherever they work now
  const loadCompanySignIn = useCallback(
    () => getCompanySignIn(ORGANIZATION_ID, "me"),
    [session?.user.id, workingIn],
  );
  const companySignIn = useLoad(loadCompanySignIn, Boolean(session) && !inNone);
  const view = homeView(
    Boolean(session),
    organizations.error,
    companySignIn.data,
  );
  const working = Boolean(session) && view === "working";
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload for whoever is signed in now, and wherever they work now
  const loadConversations = useCallback(
    () => listConversations(ORGANIZATION_ID, { limit: 100 }),
    [session?.user.id, workingIn],
  );
  const conversations = useLoad(loadConversations, working);
  // The Bots, for each conversation's orb and names.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reload for whoever is signed in now, and wherever they work now
  const loadBots = useCallback(() => everyBot(), [session?.user.id, workingIn]);
  const bots = useLoad(loadBots, working);
  const { refresh: refreshOrganizations } = organizations;
  // A hosted OpenBot's sign-in the phone couldn't renew by itself: "Sign in again" opens it.
  const [renewal, setRenewal] = useState<string | null>(null);
  useEffect(() => onRenewalNeedsClick(setRenewal), []);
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
        setOlder([]);
        setOlderCursor(undefined);
        void refreshOrganizations();
      }),
    [refreshOrganizations],
  );
  const pull = usePull(conversations.refresh, organizations.refresh);
  // Beside the list, the conversation picked, or else the newest. New chat starts its conversation there too.
  const open = picked ?? conversations.data?.conversations[0]?.id ?? null;
  const { refresh: refreshConversations } = conversations;
  useEffect(
    () =>
      wide
        ? openInPane((channelId) => {
            setPicked(channelId);
            // A conversation New chat just started is listed, and marked, at once.
            void refreshConversations();
          })
        : undefined,
    [wide, refreshConversations],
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
  const nextCursor =
    olderCursor === undefined ? conversations.data?.nextCursor : olderCursor;
  const byId = useMemo(
    () => new Map((bots.data ?? []).map((bot) => [bot.id, bot])),
    [bots.data],
  );
  const listed = useMemo(() => {
    const all = Array.from(
      new Map(
        [...(conversations.data?.conversations ?? []), ...older].map((item) => [
          item.id,
          item,
        ]),
      ).values(),
    );
    const words = query.trim().toLowerCase();
    if (!words) return all;
    return all.filter((item) =>
      [item.name, item.lastMessage ?? "", item.summary ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(words),
    );
  }, [conversations.data, older, query]);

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
    error || organizations.error || conversations.error || undefined;
  const list = (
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
      ListHeaderComponent={
        problem || renewal ? (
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
                        await renewHostedSignIn(renewal);
                        setRenewal(null);
                        await refreshOrganizations();
                        await conversations.refresh();
                      });
                    }}
                  >
                    Sign in again
                  </Button>
                }
              />
            ) : null}
          </View>
        ) : undefined
      }
      renderItem={({ item }) => {
        const withBots = item.botIds.map((id) => {
          const bot = byId.get(id);
          return {
            id,
            name: bot?.name ?? "Bot",
            seed: bot?.avatarSeed ?? id,
          };
        });
        const unread =
          Boolean(item.lastMessageAt) &&
          (!item.lastReadAt ||
            (item.lastMessageAt ?? "") > (item.lastReadAt ?? ""));
        return (
          <ConversationRow
            name={item.name}
            bots={withBots}
            lastMessage={item.lastMessage ?? item.summary}
            when={shortWhen(item.lastMessageAt ?? item.createdAt)}
            unread={unread}
            working={Boolean(item.busy) || item.work.length > 0}
            selected={wide && item.id === open}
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
      ListEmptyComponent={
        conversations.data ? (
          <EmptyState
            icon={IconMessages}
            title={query ? "No matches" : "No chats yet"}
            description={
              query
                ? "No chat has those words in it."
                : "Start one with the + button."
            }
          />
        ) : undefined
      }
      ListFooterComponent={
        nextCursor && !query ? (
          <View className="px-4 py-4">
            <Button
              variant="outline"
              isDisabled={busy}
              onPress={() => {
                void act(async () => {
                  const page = await listConversations(ORGANIZATION_ID, {
                    limit: 100,
                    cursor: nextCursor,
                  });
                  setOlder((items) => [...items, ...page.conversations]);
                  setOlderCursor(page.nextCursor);
                });
              }}
            >
              Older chats
            </Button>
          </View>
        ) : undefined
      }
    />
  );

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
              <TabHeading title="Chats" />
              <IconButton
                icon={IconEdit}
                label="New chat"
                onPress={() => router.push("/new-conversation")}
              />
            </View>
            <View className="px-4 pb-2">
              <SearchField
                value={query}
                onChangeText={setQuery}
                placeholder="Search chats"
              />
            </View>
            {list}
          </View>
          <View className="flex-1">
            {open ? <Conversation key={open} channelId={open} inPane /> : null}
          </View>
        </Panes>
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
            placeholder: "Search chats",
            // Android draws its search icon and field in its own gray, which a dark page hides: the text color here.
            headerIconColor: foreground,
            textColor: foreground,
            hintTextColor: muted,
            placement: "integratedButton",
            onChangeText: (event) => setQuery(event.nativeEvent.text),
            onCancelButtonPress: () => setQuery(""),
            onClose: () => setQuery(""),
          },
          ...tabRoot("Chats", [
            {
              label: "New chat",
              sf: "square.and.pencil",
              icon: IconEdit,
              onPress: () => router.push("/new-conversation"),
            },
          ]),
        }}
      />
      {list}
    </Screen>
  );
}
