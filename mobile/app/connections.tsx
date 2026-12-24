import { Redirect, router, Stack } from "expo-router";
import { useState } from "react";
import { Alert, View } from "react-native";
import { ME, ORGANIZATION_ID } from "../src/api";
import { createApp, deleteApp, getApp } from "../src/api/generated/apps/apps";
import {
  disconnectApp,
  getConnectionDisconnectPreview,
} from "../src/api/generated/connections/connections";
import type { DirectoryAppEntry } from "../src/api/generated/model";
import { authClient } from "../src/auth";
import {
  AppLogo,
  AppStateIcon,
  EmptyState,
  LoadMore,
  Notice,
  Row,
  Rows,
  ScrollScreen,
  SearchField,
  Section,
  type SwipeAction,
  SwipeRow,
  Text,
} from "../src/components";
import {
  type AppStanding,
  type AppToAdd,
  connectAccount,
  directorySummary,
  disconnectWarning,
  slugOf,
  type YourApp,
} from "../src/connect-app";
import { directorySearch, pressDirectory } from "../src/directory";
import { headerActions } from "../src/header";
import {
  IconLayoutGrid,
  IconLock,
  IconPlug,
  IconPlugOff,
  IconPlus,
  IconTrash,
} from "../src/icons";
import { PHONE_CONNECT } from "../src/phone-connect";
import { useAction } from "../src/use-action";
import { useFocusRefresh } from "../src/use-focus-refresh";
import { useLoad } from "../src/use-load";
import { useLoadPages } from "../src/use-load-pages";
import { usePull } from "../src/use-pull";
import { useSettled } from "../src/use-settled";
import { loadYourConnections } from "../src/your-apps";

/** What each row says about where the app stands. */
const STANDING: Record<AppStanding, string> = {
  connected: "Connected",
  reconnect: "Needs reconnecting",
  not_connected: "Not connected",
  shared: "Your organization's shared account. Bots act as it here.",
  on: "On. It needs no account.",
};

/**
 * What leads an app's row, as the web app's Connections draws it: the app's logo, or its first letter where it has
 * none or the logo doesn't load, on the tile a row's glyph sits on, so every row lines up.
 */
function AppMark({ logo, name }: { logo: string | null; name: string }) {
  const initial = (
    <Text className="font-semibold text-sm text-muted">
      {name.trim()[0]?.toUpperCase() ?? "?"}
    </Text>
  );
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="size-8 items-center justify-center rounded-md border border-border bg-background"
    >
      <AppLogo logo={logo} size={18} fallback={initial} />
    </View>
  );
}

/** How long the typing settles before the directory is searched: each distinct term is a request to its vendor. */
const SETTLE_MS = 250;

/**
 * Connections: the apps every Bot uses as you, as the web app's Connections lists them, with the same requests.
 *
 * - The search box filters the page, and searches the wider directory (Composio's or Arcade's) once the typing
 *   settles, where this OpenBot has one.
 * - The apps already added, connected or not, each open their own screen.
 * - Connect an app: OpenBot's catalogue apps nobody has added (one press adds and connects them), the directory's
 *   matches for a search, and Browse apps for the whole directory. Somebody who can't add apps asks an admin for a
 *   directory app instead.
 * - The Vault, for the website logins Bots sign in with.
 * - The header's + adds a server by its address (Add custom MCP), for somebody who adds apps.
 *
 * An app's sign-in opens in the phone's browser, and ends back in the app where this OpenBot offers it
 * (`mobileConnections`), or on the web app's Connections page, closed with Done (src/connect-app.ts `returnToFor`).
 */
export default function Connections() {
  const { data: session, isPending } = authClient.useSession();
  const person = session?.user.id;
  const action = useAction();
  const [search, setSearch] = useState("");
  const connections = useLoad(
    { queryKey: ["connections"], queryFn: loadYourConnections },
    Boolean(person),
  );
  // Back from an app's screen, or from the web app: the row says what was done there.
  const { refresh } = connections;
  useFocusRefresh(refresh);
  const pull = usePull(refresh);
  const data = connections.data;
  const query = search.trim().toLocaleLowerCase();
  /*
   * The directory's matches for what is typed, once the typing settles: 20 at a time, the next only as the person
   * asks. A term is never sent empty.
   */
  const directoryAvailable = data?.directoryAvailable ?? false;
  const settledQuery = useSettled(query, SETTLE_MS);
  const directory = useLoadPages(
    directorySearch(settledQuery),
    directoryAvailable && Boolean(settledQuery),
  );
  const found =
    directoryAvailable && settledQuery
      ? {
          term: settledQuery,
          entries: directory.data,
          failed: Boolean(directory.error) && !directory.data,
        }
      : undefined;
  if (!session && !isPending) return <Redirect href="/" />;
  const matches = (text: string) => text.toLocaleLowerCase().includes(query);
  const apps = data?.apps.filter((app) => matches(app.title));
  const toAdd = (data?.toAdd ?? []).filter((app) =>
    matches(`${app.title} ${app.summary}`),
  );
  const returnTo = data?.returnTo ?? "connections";
  const mayAdd = data?.mayAdd ?? false;
  // The directory's matches not on the page already, only while they answer what is typed now.
  const listedTitles = new Set(
    [...(apps ?? []), ...toAdd].map((app) => app.title.toLocaleLowerCase()),
  );
  const fromDirectory =
    found && found.term === query
      ? (found.entries ?? []).filter(
          (entry) =>
            entry.appId === null &&
            !listedTitles.has(entry.title.toLocaleLowerCase()),
        )
      : [];
  /**
   * One press of Connect on a catalogue app, as the web app's (app/src/lib/connections/connect-app.ts): add the app,
   * then sign in at it. An app that needs its sign-in set up first (a client typed in) is set up on the computer; an
   * app with no account is on once it is added.
   */
  function addAndConnect(app: AppToAdd) {
    void action.run(app.entryId, async () => {
      const added = await createApp(ORGANIZATION_ID, {
        from: "directory",
        directoryEntryId: app.entryId,
      });
      try {
        if (!app.signIn) return;
        const fresh = await getApp(ORGANIZATION_ID, added.id);
        if (!fresh.hasCredential && !fresh.dynamicClient)
          throw new Error(
            `${app.title} is added. Set up its sign-in in OpenBot on your computer, then connect it here.`,
          );
        const outcome = await connectAccount(
          added.id,
          { returnTo },
          PHONE_CONNECT,
        );
        if (outcome.kind === "failed") throw new Error(outcome.message);
        // An app that takes a key asks for it on its own screen.
        if (outcome.kind === "form")
          router.push({
            pathname: "/connection",
            params: { appId: added.id, title: app.title, connect: "key" },
          });
      } finally {
        await refresh();
      }
    });
  }
  /** One press on a directory app: add and connect it, or ask an admin for it. */
  function pressFound(entry: DirectoryAppEntry) {
    void action.run(entry.id, async () => {
      try {
        await pressDirectory(entry, mayAdd ? "connect" : "request", returnTo);
      } finally {
        await refresh();
      }
    });
  }
  /**
   * What an added app's row offers when swiped, asked about first: Disconnect for the person's own account, saying
   * what else it ends; otherwise Remove, which turns the app off for everyone, for somebody who may.
   */
  function swipe(app: YourApp): SwipeAction | undefined {
    if (app.standing === "connected" || app.standing === "reconnect")
      return {
        label: `Disconnect ${app.title}`,
        icon: IconPlugOff,
        tone: "danger",
        onPress: () =>
          void action.run(`swipe:${app.id}`, async () => {
            const warning = disconnectWarning(
              await getConnectionDisconnectPreview(
                ORGANIZATION_ID,
                ME,
                app.id,
              ).catch(() => undefined),
            );
            Alert.alert(
              `Disconnect ${app.title}?`,
              [`Your Bots stop using ${app.title} as you.`, warning]
                .filter(Boolean)
                .join(" "),
              [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Disconnect",
                  style: "destructive",
                  onPress: () =>
                    void action.run(app.id, async () => {
                      await disconnectApp(ORGANIZATION_ID, ME, app.id);
                      await refresh();
                    }),
                },
              ],
            );
          }),
      };
    if (!data?.removable.has(app.id)) return undefined;
    return {
      label: `Remove ${app.title}`,
      icon: IconTrash,
      tone: "danger",
      onPress: () =>
        Alert.alert(
          `Remove ${app.title}?`,
          data.personal
            ? `Your Bots stop using ${app.title}.`
            : data.justMine.has(app.id)
              ? "It's just yours, so only you and your Bots lose it."
              : `It's removed for everyone in your organization, along with every Bot's access to its tools.`,
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Remove",
              style: "destructive",
              onPress: () =>
                void action.run(app.id, async () => {
                  await deleteApp(ORGANIZATION_ID, app.id);
                  await refresh();
                }),
            },
          ],
        ),
    };
  }
  /** The round icon a row to add ends with: + to add (or ask for), a spinner while it works. */
  const addIcon = (id: string, label: string, onPress: () => void) => (
    <AppStateIcon
      state={action.busy === id ? "busy" : "add"}
      label={label}
      disabled={Boolean(action.busy)}
      onPress={onPress}
    />
  );
  const browse = directoryAvailable && !query;
  // More of the directory's matches, for what is typed now.
  const moreFound = found?.term === query && directory.more;
  const connectAnApp =
    toAdd.length + fromDirectory.length > 0 || browse || moreFound;
  const searching = Boolean(query);
  const noMatches =
    searching &&
    !apps?.length &&
    !toAdd.length &&
    !fromDirectory.length &&
    !moreFound &&
    (!directoryAvailable ||
      (found?.term === query && found.entries !== undefined && !found.failed));
  const nothing = !searching && data && data.apps.length === 0 && !connectAnApp;
  return (
    <ScrollScreen refreshing={pull.refreshing} onRefresh={pull.onRefresh}>
      <Stack.Screen
        options={headerActions(
          mayAdd
            ? [
                {
                  label: "Add custom MCP connector",
                  sf: "plus",
                  icon: IconPlus,
                  onPress: () => router.push("/add-server"),
                },
              ]
            : [],
        )}
      />
      {data ? (
        <SearchField
          value={search}
          onChangeText={setSearch}
          placeholder="Search connectors"
        />
      ) : null}
      <Notice
        message={
          action.error ||
          connections.error ||
          (found?.failed && found.term === query
            ? "Couldn't load connectors. Try again in a moment."
            : undefined)
        }
      />
      {apps?.length ? (
        <Rows>
          {apps.map((app) => (
            <SwipeRow
              key={app.id}
              action={swipe(app)}
              disabled={Boolean(action.busy)}
            >
              <Row
                icon={IconPlug}
                leading={<AppMark logo={app.logo} name={app.title} />}
                title={app.title}
                description={STANDING[app.standing]}
                // The organization's shared account, and an app with no account, have nothing here to open.
                onPress={
                  app.connect
                    ? () =>
                        router.push({
                          pathname: "/connection",
                          params: {
                            appId: app.id,
                            title: app.title,
                            connect: app.connect ?? "",
                          },
                        })
                    : undefined
                }
              />
            </SwipeRow>
          ))}
        </Rows>
      ) : null}
      {connectAnApp ? (
        <Section title="Add a connector">
          <Rows>
            {toAdd.map((app) => (
              <Row
                key={app.entryId}
                icon={IconPlug}
                title={app.title}
                description={app.summary}
                trailing={addIcon(app.entryId, `Connect ${app.title}`, () =>
                  addAndConnect(app),
                )}
              />
            ))}
            {fromDirectory.map((entry) => {
              const requested =
                !mayAdd && data?.requested.has(slugOf(entry.id));
              return (
                <Row
                  key={entry.id}
                  icon={IconPlug}
                  title={entry.title}
                  description={directorySummary(entry)}
                  trailing={
                    requested ? (
                      <AppStateIcon
                        state="requested"
                        label={`${entry.title}, requested from an admin`}
                      />
                    ) : (
                      addIcon(
                        entry.id,
                        mayAdd
                          ? `Connect ${entry.title}`
                          : `Request ${entry.title}`,
                        () => pressFound(entry),
                      )
                    )
                  }
                />
              );
            })}
            {browse ? (
              <Row
                icon={IconLayoutGrid}
                title="Browse connectors"
                description={
                  mayAdd
                    ? "Find more connectors."
                    : "Find connectors to request from an admin."
                }
                onPress={() => router.push("/browse-apps")}
              />
            ) : null}
          </Rows>
          <LoadMore
            more={moreFound}
            loading={directory.loadingMore}
            onPress={() => void directory.loadMore()}
          />
        </Section>
      ) : null}
      {noMatches ? (
        <EmptyState
          icon={IconPlug}
          title="No matches"
          description={`Nothing matches “${search.trim()}”.`}
        />
      ) : null}
      {nothing ? (
        <EmptyState
          icon={IconPlug}
          title="No connectors yet"
          description={
            data?.lockedDown
              ? "Connectors show up here once an admin adds them."
              : "Add connectors in OpenBot on your computer, then connect your accounts here."
          }
        />
      ) : null}
      {data && !searching ? (
        <Rows>
          <Row
            icon={IconLock}
            title="Vault"
            description="Website logins you saved when signing a Bot in."
            onPress={() => router.push("/vault")}
          />
        </Rows>
      ) : null}
    </ScrollScreen>
  );
}
