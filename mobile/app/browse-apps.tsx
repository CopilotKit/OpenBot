import { Redirect } from "expo-router";
import { Button } from "heroui-native/button";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, View } from "react-native";
import { SvgUri } from "react-native-svg";
import { useCSSVariable } from "uniwind";
import type { DirectoryAppEntry } from "../src/api/generated/model";
import { authClient } from "../src/auth";
import {
  EmptyState,
  Notice,
  Screen,
  ScreenList,
  SearchField,
  Text,
} from "../src/components";
import { directorySummary, slugOf } from "../src/connect-app";
import { directoryPage, pressDirectory } from "../src/directory";
import { IconPlug } from "../src/icons";
import { useAction } from "../src/use-action";
import { useLoad } from "../src/use-load";
import { loadYourConnections } from "../src/your-apps";

/** How long the typing settles before the directory is searched: each distinct term is a request to its vendor. */
const SETTLE_MS = 250;

/** How big an app's logo is drawn beside its name. */
const LOGO = 20;

/**
 * An app's logo from the directory, as the web app shows it, small beside its name. Directory logos are SVG, served
 * from addresses with no .svg at the end, so it is drawn by react-native-svg first; one that isn't SVG is tried as an
 * image, and an app whose logo doesn't load shows none.
 */
function AppLogo({ logo }: { logo: string | null }) {
  const [as, setAs] = useState<"svg" | "image" | "none">("svg");
  if (!logo || as === "none") return null;
  return as === "svg" ? (
    <SvgUri
      uri={logo}
      width={LOGO}
      height={LOGO}
      onError={() => setAs("image")}
    />
  ) : (
    <Image
      source={{ uri: logo }}
      style={{ width: LOGO, height: LOGO }}
      resizeMode="contain"
      onError={() => setAs("none")}
      accessibilityIgnoresInvertColors
    />
  );
}

/** The list as read so far, for the search it answers. */
type Listing = {
  search: string;
  entries: DirectoryAppEntry[];
  nextCursor: string | null;
  total: number;
};

/**
 * Browse apps, opened from Connections: the whole directory of apps (Composio's or Arcade's), as the web app's Browse
 * apps lists it (listAppDirectory, fifty at a time, the next page read as the list nears its end), searched by name.
 * One press adds and connects an app, or, for somebody who can't add apps, asks an admin for it: the same press as
 * Connections' search (src/directory.ts).
 */
export default function BrowseApps() {
  const { data: session, isPending } = authClient.useSession();
  const muted = useCSSVariable("--color-muted") as string | undefined;
  const action = useAction();
  const loadAbout = useCallback(() => loadYourConnections(), []);
  const about = useLoad(loadAbout, Boolean(session));
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [listing, setListing] = useState<Listing>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // The term the newest read is for, so an older answer never replaces a newer one.
  const asked = useRef("");
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [search]);
  const read = useCallback(async (search: string, after?: Listing) => {
    asked.current = search;
    setLoading(true);
    setError("");
    try {
      const page = await directoryPage(search, after?.nextCursor ?? undefined);
      if (asked.current !== search) return;
      setListing({
        search,
        entries: [...(after?.entries ?? []), ...page.entries],
        nextCursor: page.nextCursor,
        total: page.total ?? 0,
      });
    } catch (failure) {
      if (asked.current === search)
        setError(
          failure instanceof Error
            ? failure.message
            : "Couldn't load the apps you can connect. Try again in a moment.",
        );
    } finally {
      if (asked.current === search) setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (session) void read(term);
  }, [term, session, read]);
  if (!session && !isPending) return <Redirect href="/" />;
  const mayAdd = about.data?.mayAdd ?? false;
  const returnTo = about.data?.returnTo ?? "connections";
  const requested = about.data?.requested ?? new Set<string>();
  const entries = listing?.search === term ? listing.entries : [];
  function press(entry: DirectoryAppEntry) {
    void action.run(entry.id, async () => {
      await pressDirectory(entry, mayAdd ? "connect" : "request", returnTo);
      // The row says what the press came to: added, or requested.
      await about.refresh();
      if (mayAdd)
        setListing((current) =>
          current
            ? {
                ...current,
                entries: current.entries.map((each) =>
                  each.id === entry.id
                    ? { ...each, appId: slugOf(each.id) }
                    : each,
                ),
              }
            : current,
        );
    });
  }
  const trailing = (entry: DirectoryAppEntry) => {
    if (entry.appId !== null)
      return (
        <Text tone="muted" className="text-sm">
          Added
        </Text>
      );
    if (!mayAdd && requested.has(slugOf(entry.id)))
      return (
        <Text tone="muted" className="text-sm">
          Requested
        </Text>
      );
    if (action.busy === entry.id) return <ActivityIndicator color={muted} />;
    return (
      <Button
        size="sm"
        variant="secondary"
        isDisabled={Boolean(action.busy)}
        onPress={() => press(entry)}
      >
        {mayAdd ? "Connect" : "Request"}
      </Button>
    );
  };
  const personal = about.data?.personal ?? false;
  const intro = !about.data
    ? undefined
    : personal
      ? "Connect an app so your Bots can use it."
      : mayAdd
        ? "Connect an app to use it yourself. Everyone in your organization can then connect their own account."
        : "Find an app and ask an admin for it. Once it's ready, connect your own account.";
  const count =
    listing?.search !== term
      ? ""
      : term
        ? `${listing.total} ${listing.total === 1 ? "match" : "matches"}`
        : listing.total
          ? `${listing.total} apps. Search by name to narrow them.`
          : "";
  return (
    <Screen>
      <ScreenList
        data={entries}
        keyExtractor={(entry) => entry.id}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        onEndReachedThreshold={0.5}
        onEndReached={() => {
          if (listing?.nextCursor && !loading && listing.search === term)
            void read(term, listing);
        }}
        ListHeaderComponent={
          <View className="gap-3 px-4 pt-3 pb-2">
            {intro ? (
              <Text tone="muted" className="text-sm">
                {intro}{" "}
                {personal
                  ? "OpenBot hasn't reviewed these apps."
                  : "Nobody here has reviewed these apps."}
              </Text>
            ) : null}
            <SearchField
              value={search}
              onChangeText={setSearch}
              placeholder="Search by app name"
            />
            <Notice message={action.error || error || about.error} />
            {count ? (
              <Text variant="caption" tone="muted" className="px-1">
                {count}
              </Text>
            ) : null}
          </View>
        }
        renderItem={({ item: entry }) => (
          // Two columns, as the phone's own app lists: the app (its logo beside its name, what it does under them),
          // and what a press does.
          <View className="flex-row items-center gap-4 px-4 py-3">
            <View className="flex-1 gap-1">
              <View className="flex-row items-center gap-2">
                <AppLogo logo={entry.logo} />
                <Text variant="label" numberOfLines={1} className="shrink">
                  {entry.title}
                </Text>
              </View>
              <Text
                tone="muted"
                numberOfLines={2}
                className="text-sm leading-5"
              >
                {directorySummary(entry)}
              </Text>
            </View>
            {trailing(entry)}
          </View>
        )}
        ListEmptyComponent={
          listing?.search === term && !loading && !error ? (
            term ? (
              <EmptyState
                icon={IconPlug}
                title="No matches"
                description={`No app matches “${term}”.`}
              />
            ) : (
              <EmptyState
                icon={IconPlug}
                title="No apps"
                description="No apps to show yet. Try again in a moment."
              />
            )
          ) : (
            <View className="items-center py-10">
              {loading ? <ActivityIndicator color={muted} /> : null}
            </View>
          )
        }
        ListFooterComponent={
          loading && entries.length ? (
            <View className="items-center py-6">
              <ActivityIndicator color={muted} />
            </View>
          ) : undefined
        }
      />
    </Screen>
  );
}
