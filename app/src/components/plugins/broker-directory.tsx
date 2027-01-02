import {
  type UseInfiniteQueryResult,
  useInfiniteQuery,
  useQueries,
  useQuery,
} from "@tanstack/react-query";
import { Link, type LinkOptions } from "@tanstack/react-router";
import * as React from "react";
import {
  AppsNavigation,
  useAppsSearch,
} from "@/components/connections/apps-toolbar";
import {
  IconChevronRight,
  IconKey,
  IconPlug,
  IconSearch,
} from "@/components/icons";
import { PageSearch } from "@/components/layout/page-search";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import type { ConnectInNewTab } from "@/components/plugins/connect-in-new-tab";
import { DirectoryMark } from "@/components/plugins/directory-mark";
import { KeyVersionLine } from "@/components/plugins/key-version";
import {
  AddCustomMcpItem,
  PluginsPage,
} from "@/components/plugins/plugins-page";
import { RefusalSaid } from "@/components/plugins/refusal-said";
import {
  type DirectoryPressMode,
  useDirectoryPress,
} from "@/components/plugins/use-directory-press";
import { SettingsLinkRow } from "@/components/settings/settings-link-row";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { SearchInput } from "@/components/ui/search-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { myAppRequestsQueryOptions } from "@/lib/app-access/queries";
import {
  categories,
  categorySearch,
  type DiscoveryCategory,
  popularNames,
  sameAppName,
} from "@/lib/apps/discovery";
import {
  appsQueryOptions,
  type DirectoryApp,
  type DirectoryAppPage,
  directoryAppPagesQueryOptions,
  directoryCategoriesQueryOptions,
  directorySlug,
  popularAppQueryOptions,
} from "@/lib/apps/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { CONNECT_PRESSED } from "@/lib/connections/connect-press";
import { useAppsOpen } from "@/lib/enterprise/apps-open";
import { loadFailure } from "@/lib/load-failure";
import { type ManagePaths, useManagePaths } from "@/lib/manage-paths";
import { sentTo } from "@/lib/organizations/admin-names";
import { useOrganizationAdmins } from "@/lib/organizations/queries";
import {
  type DirectoryAppState,
  directoryAppState,
  directoryConnect,
} from "@/lib/plugins/directory-state";
import {
  consentBreadth,
  coverageWarning,
  keyNeededLine,
} from "@/lib/plugins/enablement-notes";
import {
  directoryDescriptions,
  directoryReadFailure,
  type PluginsProvider,
  providerVocabulary,
} from "@/lib/plugins/provider-vocabulary";
import { connectionsQueryOptions } from "@/lib/plugins/queries";
import { matchedActionWords } from "@/lib/plugins/tool-words";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { readSettled } from "@/lib/settled-read";

/**
 * The active broker's directory. Connections offers curated picks and category shortcuts;
 * Admin retains its paged list. Both use the same directory entries and connection actions.
 *
 * Adding one is account-wide, and it still reads nothing. Every app here is reached as whoever is
 * asking, so a person's own connection is what makes their own mail or messages readable.
 *
 * ONE PRESS, WHEREVER IT IS OPENED. Somebody who may add apps (the personal edition's one person, or
 * an admin of their organization, which is OpenBot Cloud's usual case) presses Connect: the app is
 * added for everybody and their own sign-in or key form follows on the same press, from Connections
 * and from Admin alike. Admin's Browse apps used to stop at "Add", and the row then asked for a
 * second press to Connect; "turn it on, then connect it" was a step nobody read as one. With apps
 * open a member connects in the same press; locked down, a member asks an admin for it. `place`
 * decides only where the back button and the app's page go.
 *
 * A COMPONENT AND NOT A ROUTE, so every directory route is the same screen rather than several that
 * drift. A route file importing another route file is how that drift starts, so none does. Every
 * vendor word is read from {@link providerVocabulary}; nothing here spells a vendor, and nothing
 * here branches on which one it is — a `provider === "composio"` test inside a screen is the same
 * mistake wearing a conditional.
 */
/** Placeholder rows while the directory loads: enough to fill the view, not to suggest a count. */
const LOADING_ROWS = ["a", "b", "c", "d", "e", "f"];

/** The results' section on Browse apps, which a category or "Browse all connectors" scrolls back to. */
const RESULTS_ID = "directory-results";

/** Where the directory was opened from: a person's Connections, or Admin's Apps. */
export type DirectoryPlace = "connections" | "admin";

/** "suggested", "all", or one of the server's categories. */
type DirectoryShowing = string;

/**
 * What the new design's Add connector lists: Suggested (the popular picks), every app, or one of
 * the server's categories, as the design's menu beside the list's label (#appCategory).
 */
function DirectoryShows({
  categories,
  value,
  onChange,
}: {
  categories: readonly string[];
  value: DirectoryShowing;
  onChange: (next: DirectoryShowing) => void;
}) {
  const choices = [
    { value: "suggested", label: "Suggested" },
    { value: "all", label: "All connectors" },
    ...categories.map((name) => ({ value: name, label: name })),
  ];
  return (
    <Select
      items={choices}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
      value={value}
    >
      <SelectTrigger aria-label="Browse connectors" size="sm" variant="filter">
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end" alignItemWithTrigger={false}>
        {choices.map((choice) => (
          <SelectItem key={choice.value} value={choice.value}>
            {choice.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * What a press does for this person, opened from `place`. Admin is opened only by an admin, so
 * there it is always Connect. With apps open (`open`, the organization's switch) a member connects
 * too; locked down, a member asks an admin.
 */
export function directoryPressMode(input: {
  edition: "team" | "personal";
  place: DirectoryPlace;
  role: string | null | undefined;
  open?: boolean;
}): DirectoryPressMode {
  if (input.edition === "personal" || input.place === "admin") return "connect";
  return isOrganizationAdmin(input.role) || input.open === true
    ? "connect"
    : "request";
}

/** The directory's title and Back link are available even if setup cannot be read. */
export function directoryHeading(
  place: DirectoryPlace,
  provider: PluginsProvider,
  paths: ManagePaths,
) {
  if (place === "connections")
    return {
      backButton: { label: "Connectors", linkProps: { to: "/connections" } },
      phoneTitle: "Add connector",
      title: "Add connector",
    } as const;
  return {
    backButton: { label: paths.pluginsLabel, linkProps: paths.plugins() },
    title: providerVocabulary(provider).directoryLabel,
  };
}

export function BrokerDirectory({
  provider,
  place = "admin",
}: {
  provider: PluginsProvider;
  place?: DirectoryPlace;
}) {
  const paths = useManagePaths();
  const [search, setSearch] = useAppsSearch();
  /*
   * Debounced, as on People, and for a stronger reason: every distinct term is a cache key of its
   * own and a request to the vendor, so typing a name un-debounced is a round trip per keystroke
   * against somebody else's rate limit.
   */
  const [query, setQuery] = React.useState("");
  React.useEffect(() => {
    const timer = setTimeout(() => {
      if (search.trim()) setCategory(null);
      setQuery(search);
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  /*
   * A page at a time: the first as soon as it comes, the next as the person scrolls toward the end
   * (`MoreWhenSeen`). Reading every page before drawing any kept this screen on its placeholders
   * for a quarter of a minute.
   */
  const discover = place === "connections";
  /** The new design's Add connector: one search, a list of rows, and a menu for what it shows. */
  const drawn = useRedesignDrawn() && discover;
  /*
   * The server's categories, where it lists them: then a category is the server's filter and the
   * search matches actions too. A server that doesn't list them gets neither asked of it, and the
   * new design's menu offers only Suggested and All connectors.
   */
  const served = useQuery({
    ...directoryCategoriesQueryOptions(),
    enabled: drawn,
  }).data;
  const narrows = drawn && Array.isArray(served);
  const [category, setCategory] = React.useState<string | null>(null);
  const [all, setAll] = React.useState(false);
  const popular = discover && !category && !all && !query.trim();
  const picks = useQueries({
    queries: popularNames.map((name) => ({
      ...popularAppQueryOptions(name),
      enabled: popular,
    })),
  });
  const featured = picks.flatMap(
    (result, index) =>
      result.data?.apps.find((app) =>
        sameAppName(app.title, popularNames[index]),
      ) ?? [],
  );
  const loadingPicks = popular && picks.some((result) => result.isPending);
  const showFeatured = popular && (loadingPicks || featured.length > 0);
  const apps = useInfiniteQuery({
    ...(narrows
      ? directoryAppPagesQueryOptions(query, {
          category: category ?? undefined,
          matchActions: query.trim() !== "",
        })
      : directoryAppPagesQueryOptions(
          category && category in categorySearch
            ? categorySearch[category as DiscoveryCategory]
            : query,
        )),
    enabled: !showFeatured,
  });
  const toolbar = React.useRef<HTMLDivElement>(null);
  function choose(next: string | null, showAll = false) {
    setCategory(next);
    setAll(showAll);
    setSearch("");
    setQuery("");
    // Back to the results' title when it has scrolled up under the stuck toolbar.
    const results = document.getElementById(RESULTS_ID);
    if (results && toolbar.current) {
      const bottom = toolbar.current.getBoundingClientRect().bottom;
      if (results.getBoundingClientRect().top < bottom) {
        results.style.scrollMarginTop = `${toolbar.current.offsetHeight}px`;
        results.scrollIntoView({ block: "start" });
      }
    }
  }
  const personal = paths.edition === "personal";
  const role = useQuery(currentUserQueryOptions()).data?.role;
  const open = useAppsOpen();
  const mode = directoryPressMode({
    edition: paths.edition,
    place,
    role,
    open,
  });
  /** From Connections the app's page is under Connections, in either edition. */
  const ownPages = personal || place === "connections";
  /*
   * WHETHER EACH ADDED APP IS CONNECTED, which the directory itself cannot say: it knows an app is
   * added, and adding records the app without signing anybody in to it. These are the reads the
   * Connections list and the app's page answer the same question from.
   */
  const plugins = useQuery(appsQueryOptions());
  const connections = useQuery(connectionsQueryOptions());
  /** A member's own requests still waiting, so a row they asked for reads "Requested". */
  const mine = useQuery(myAppRequestsQueryOptions(mode === "request"));
  const requested = new Set((mine.data ?? []).map((request) => request.appKey));
  /*
   * WHO A REQUEST WENT TO, under Requested: the organization's admins, any of whom can answer it,
   * as a Bot's card says it (`RequestAction`). Read only while something is asked for.
   */
  const sent = sentTo(useOrganizationAdmins(requested.size > 0));
  const press = useDirectoryPress(mode);
  const { tab, signingIn } = press;
  const { waiting } = tab;
  const entries = showFeatured
    ? featured
    : (apps.data?.pages.flatMap((page) => page.apps) ?? []);
  const pending = showFeatured
    ? loadingPicks && !featured.length
    : !readSettled(apps);
  const failure = showFeatured || apps.data ? null : apps.error;
  /** How many the whole list holds; counted from the rows only once they are all here. */
  const total =
    apps.data?.pages[0]?.total ?? (apps.hasNextPage ? null : entries.length);
  const stateOf = (entry: DirectoryApp) =>
    directoryAppState(entry, {
      servers: plugins.data,
      connections: connections.data?.connections,
    });

  const listed = showFeatured
    ? [
        ...entries.filter((entry) => entry.appId === null),
        ...entries.filter((entry) => entry.appId !== null),
      ]
    : entries;
  /*
   * Browse apps lays the directory out as a grid of separate cards, not one `PageRows` list: the
   * layout skill's accepted Connections tiles precedent, because apps are picked out by their mark
   * rather than read down a list. Admin's directory stays a list of rows.
   */
  const Rows = discover && !drawn ? "div" : PageRows;
  const cards = discover && !drawn;
  /*
   * WHERE AN ADDED KEY VERSION'S PAGE IS, beside the sign-in it was offered under. Its key form opens
   * on arrival while this person hasn't connected it, as Connect on a key app's own row does: the
   * press goes on in router state, never the address.
   */
  const keyVersionLink = (keyAppId: string | null): LinkOptions | null => {
    if (keyAppId === null) return null;
    if (!ownPages) return paths.plugin(keyAppId);
    const keyState = directoryAppState(
      { appId: keyAppId, connectsWith: "key" },
      { servers: plugins.data, connections: connections.data?.connections },
    );
    return {
      to: "/connections/$key",
      params: { key: keyAppId },
      ...(keyState.kind === "not_connected" ? { state: CONNECT_PRESSED } : {}),
    };
  };

  const signedIn =
    signingIn !== null &&
    listed.some(
      (entry) => entry.id === signingIn && stateOf(entry).kind === "connected",
    );
  const { signedIn: endSignIn } = press;
  React.useEffect(() => {
    if (signedIn) endSignIn();
  }, [signedIn, endSignIn]);
  const description = directoryDescriptions(
    personal
      ? "personal"
      : place === "admin"
        ? "team"
        : mode === "request"
          ? "request"
          : "connect",
  );

  const content = (
    <>
      {drawn && (
        <PageSearch
          label="Search connectors"
          onChange={setSearch}
          placeholder={
            narrows ? "Search apps and actions" : "Search connectors"
          }
          value={search}
        />
      )}
      {discover && !drawn && (
        <>
          <AppsNavigation browsing search={search} provider={provider} />
          <fieldset
            className="mt-2 flex flex-wrap gap-1.5"
            aria-label="Categories"
          >
            {categories.map((name) => (
              <Button
                key={name}
                size="xs"
                variant={category === name ? "secondary" : "outline"}
                aria-pressed={category === name}
                onClick={() => choose(category === name ? null : name)}
              >
                {name}
              </Button>
            ))}
            <Button
              size="xs"
              variant="outline"
              render={
                <Link
                  to="/connections"
                  search={{ view: "catalogue" }}
                  state={{ appsSearch: search }}
                />
              }
            >
              Available here
            </Button>
          </fieldset>
        </>
      )}
      <PageSection
        className={cards ? "mt-4" : undefined}
        action={
          drawn ? (
            <DirectoryShows
              categories={narrows && served ? served : []}
              value={category ?? (all ? "all" : "suggested")}
              onChange={(next) =>
                next === "suggested"
                  ? choose(null)
                  : next === "all"
                    ? choose(null, true)
                    : choose(next)
              }
            />
          ) : discover ? (
            <div className="flex items-center gap-3">
              {!showFeatured && total !== null && !pending && (
                <span className="text-muted-foreground text-sm tabular-nums">
                  {total.toLocaleString()}{" "}
                  {query
                    ? total === 1
                      ? "match"
                      : "matches"
                    : total === 1
                      ? "connector"
                      : "connectors"}
                </span>
              )}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => choose(null, !all || !!category)}
              >
                {all && !category
                  ? "Show popular connectors"
                  : "Browse all connectors"}
              </Button>
            </div>
          ) : undefined
        }
        description={discover ? undefined : description.search}
        id={discover ? RESULTS_ID : undefined}
        title={
          discover
            ? (category ??
              (query
                ? "Search results"
                : showFeatured
                  ? "Popular connectors"
                  : "All connectors"))
            : "Connectors"
        }
      >
        {press.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            <RefusalSaid error={press.error} />
          </p>
        ) : null}
        {/* How many the list holds, said to a screen reader as it changes, as the design's #appCount. */}
        {drawn ? (
          <span className="sr-only" role="status">
            {pending || total === null
              ? ""
              : `${total.toLocaleString()} ${total === 1 ? "connector" : "connectors"}`}
          </span>
        ) : null}

        {!discover && (
          <SearchInput
            aria-label="Search connectors"
            className="mt-4"
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search by connector name"
            value={search}
          />
        )}

        {/*
         * Pending, error, empty, rows. Pending draws placeholder rows until the first page comes,
         * since a bare search box over blank space read as a page with nothing on it. They assert
         * nothing, so no sentence claims anything mid-fetch. The error is the first page's: a later
         * page that fails keeps the rows already here and says so under them (`MoreWhenSeen`).
         */}
        {pending ? (
          <div aria-busy="true" aria-label="Loading connectors" role="status">
            <PageRows>
              {LOADING_ROWS.map((key, index) => (
                <React.Fragment key={key}>
                  {index > 0 ? <Separator /> : null}
                  <Item size="sm">
                    <ItemMedia variant="icon">
                      <Skeleton className="size-full" />
                    </ItemMedia>
                    <ItemContent className="gap-1.5">
                      <Skeleton className="h-3.5 w-32" />
                      <Skeleton className="h-3 w-64" />
                    </ItemContent>
                  </Item>
                </React.Fragment>
              ))}
            </PageRows>
          </div>
        ) : failure ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {/*
             * The server's own sentence, as the enable failure above already does. A keyless
             * deployment is refused with one naming the key's environment variable, and that name is
             * the single thing an operator who reached this URL needs to read; the derived line
             * stays as the fallback for a failure that arrived carrying no message of its own.
             */}
            {loadFailure(
              failure,
              failure.message || directoryReadFailure(provider),
            )}
          </p>
        ) : listed.length === 0 ? (
          <PageEmpty
            icon={query ? IconSearch : IconPlug}
            title={query || category ? "No matches" : "No connectors"}
          >
            {query
              ? `No connector matches "${query}". Clear the search to see them all.`
              : category
                ? `No connectors in ${category} yet. Browse all connectors to see the rest.`
                : "No connectors to show yet. Try again in a moment."}
            {drawn && (query || category) ? (
              <Button
                className="mt-3"
                onClick={() => choose(null, true)}
                size="sm"
                variant="ghost"
              >
                Show all connectors
              </Button>
            ) : null}
          </PageEmpty>
        ) : (
          <>
            {/*
             * How many there are, before the list: with no search, this is the whole directory,
             * counted by the server across every page rather than by the rows read so far.
             */}
            {!discover && (
              <p className="mt-4 text-muted-foreground text-xs">
                {query
                  ? total === null
                    ? null
                    : `${total.toLocaleString()} ${total === 1 ? "match" : "matches"}`
                  : total === null
                    ? "Search by name to narrow them."
                    : `${total.toLocaleString()} connectors. Search by name to narrow them.`}
              </p>
            )}
            <div className={cards ? "@container" : undefined}>
              <Rows
                className={
                  cards ? "mt-2 grid gap-3 @min-[36rem]:grid-cols-2" : "mt-2"
                }
              >
                {listed.map((entry, index) => {
                  // One mutation serves every row, so which rows are mid-request is tracked beside it
                  // rather than read off it (`useDirectoryPress`).
                  const isAdding = press.adding.has(entry.id);
                  const slug = directorySlug(entry.id) ?? entry.id;
                  const state = stateOf(entry);
                  const mine = signingIn === entry.id;
                  // The action a search matched, in words, where the server says one; else the summary.
                  const words =
                    (drawn &&
                      matchedActionWords(entry.id, entry.matchedAction)) ||
                    entry.summary;

                  return (
                    <React.Fragment key={entry.id}>
                      {/* The test id names the screen, not the vendor: this module draws whichever
                      broker is active, and the id is not user-visible. */}
                      <Item
                        className={
                          cards
                            ? "grid min-w-0 grid-cols-[auto_minmax(0,1fr)] grid-rows-[1fr_auto] items-start gap-3 bg-card p-4"
                            : undefined
                        }
                        variant={cards ? "outline" : undefined}
                        data-testid={`directory-${directorySlug(entry.id) ?? entry.id}`}
                        size="sm"
                      >
                        <DirectoryMark
                          appId={slug}
                          logo={entry.logo}
                          name={entry.title}
                        />
                        <ItemContent>
                          <ItemTitle>{entry.title}</ItemTitle>
                          {/*
                           * The new design's row keeps it to one line, cut with an ellipsis, as the
                           * design's directory does; the whole of it stays in the page for a screen
                           * reader, and in the title for a pointer resting on it.
                           */}
                          <ItemDescription
                            className={drawn ? "line-clamp-1" : undefined}
                            title={words}
                          >
                            {words}
                          </ItemDescription>
                          {entry.cannotConnect ? (
                            <UnavailableNote said={entry.cannotConnect} />
                          ) : (
                            <>
                              <KeyNeededNote app={entry} />
                              {entry.appId !== null ? null : (
                                <CoverageNote app={entry} />
                              )}
                              {entry.appId !== null ? null : (
                                <BreadthNote app={entry} />
                              )}
                            </>
                          )}
                          {entry.keyVersion ? (
                            <KeyVersionLine
                              keyVersion={entry.keyVersion}
                              link={keyVersionLink(entry.keyVersion.appId)}
                              mode={mode}
                              onPress={() => press.pressKey(entry)}
                              pending={press.addingKey.has(entry.id)}
                            />
                          ) : null}
                          {mine ? (
                            <SignInNote name={entry.title} tab={tab} />
                          ) : null}
                        </ItemContent>
                        <ItemActions
                          className={
                            cards
                              ? "col-span-2 justify-between border-t pt-2"
                              : undefined
                          }
                        >
                          {/* The size of the decision, stated before it is made: an app is not one
                          tool, and "167 actions" is what says so. The new design's row has no room. */}
                          {drawn ? null : (
                            <span className="text-muted-foreground text-xs">
                              {entry.actionCount} actions
                            </span>
                          )}
                          {/*
                           * An app this deployment already has says where it stands rather than
                           * offering to add it again. A second add would ask the server to record an
                           * app it already holds, and there is nothing on the row to suggest that
                           * would be harmless.
                           */}
                          {entry.cannotConnect ? (
                            /*
                             * Listed so a person who looks for it learns why, with nothing to press:
                             * no Connect and no Request, since neither can work here.
                             */
                            <span className="text-muted-foreground text-xs">
                              Not available
                            </span>
                          ) : state.kind === "addable" && mode === "request" ? (
                            requested.has(slug) ? (
                              sent ? (
                                <span
                                  className="flex max-w-56 flex-col items-end text-right text-muted-foreground text-xs"
                                  role="status"
                                >
                                  <span>Requested</span>
                                  <span>{sent}</span>
                                </span>
                              ) : (
                                <span className="text-muted-foreground text-xs">
                                  Requested
                                </span>
                              )
                            ) : (
                              <RowPress
                                aria-label={`Request ${entry.title}`}
                                disabled={press.requesting.has(slug)}
                                drawn={drawn}
                                onClick={() => press.press(entry)}
                              >
                                {press.requesting.has(slug)
                                  ? "Requesting…"
                                  : "Request"}
                              </RowPress>
                            )
                          ) : state.kind === "addable" ? (
                            /*
                             * Connect, never Add: the press adds the app and goes straight on to this
                             * person's own sign-in or key form (`useDirectoryPress`).
                             */
                            <RowPress
                              aria-label={
                                isAdding ? undefined : `Connect ${entry.title}`
                              }
                              disabled={isAdding || (mine && tab.pending)}
                              drawn={drawn}
                              onClick={() => press.press(entry)}
                            >
                              {isAdding ? "Connecting…" : "Connect"}
                            </RowPress>
                          ) : (
                            <DirectoryRowState
                              connectLink={
                                directoryConnect(entry) === "key" &&
                                state.kind === "not_connected"
                                  ? ownPages
                                    ? {
                                        to: "/connections/$key",
                                        params: { key: state.serverId },
                                        state: CONNECT_PRESSED,
                                      }
                                    : paths.plugin(state.serverId)
                                  : null
                              }
                              drawn={drawn}
                              name={entry.title}
                              onConnect={
                                state.kind === "not_connected"
                                  ? () =>
                                      press.connect(entry.id, state.serverId)
                                  : undefined
                              }
                              opening={mine && tab.pending}
                              personal={ownPages}
                              state={state}
                              waiting={mine && waiting}
                            />
                          )}
                        </ItemActions>
                      </Item>
                      {!cards && index !== listed.length - 1 && <Separator />}
                    </React.Fragment>
                  );
                })}
              </Rows>
            </div>
            {!showFeatured && (
              <MoreWhenSeen
                failure={directoryReadFailure(provider)}
                pages={apps}
              />
            )}
          </>
        )}
        {discover && (
          <p className="mt-4 text-xs text-muted-foreground">
            {personal
              ? "OpenBot hasn’t reviewed these connectors."
              : "Nobody in your organization has reviewed these connectors."}
          </p>
        )}
      </PageSection>
      {drawn ? (
        <PageSection title="Other services">
          {mode === "connect" ? (
            <PageRows>
              <SettingsLinkRow
                description="Use a server address."
                icon={IconPlug}
                link={{ to: "/connections/new" }}
                title="Add custom MCP connector"
              />
            </PageRows>
          ) : (
            <p className="text-muted-foreground text-sm">
              Only an admin can add a custom connector here.
            </p>
          )}
        </PageSection>
      ) : null}
      {/* OpenBot's step before a sign-in, in OpenBot Desktop's window. */}
      {tab.consentStep}
    </>
  );
  if (discover && !drawn)
    return (
      <PluginsPage
        active="apps"
        add={mode === "connect" ? <AddCustomMcpItem /> : undefined}
        onSearch={setSearch}
        search={search}
        toolbarRef={toolbar}
      >
        {content}
      </PluginsPage>
    );
  return (
    <PageShell
      {...directoryHeading(place, provider, paths)}
      description={drawn ? undefined : description.page}
    >
      {content}
    </PageShell>
  );
}

/**
 * The next page of the directory, asked for as the end of the list comes into view.
 *
 * Nothing to see while it works: the rows simply continue. A margin below the view asks a little
 * before the person reaches the end, so the rows are usually there when they do, and a screen
 * taller than one page fills itself, since the end is in view as soon as a page lands. A page that
 * fails keeps every row already here, says so beneath them, and offers to try again.
 */
function MoreWhenSeen({
  pages,
  failure,
}: {
  pages: Pick<
    UseInfiniteQueryResult<{ pages: DirectoryAppPage[] }>,
    | "data"
    | "hasNextPage"
    | "isFetchingNextPage"
    | "isFetchNextPageError"
    | "fetchNextPage"
    | "error"
  >;
  /** What to say when a page fails and the server said nothing of its own. */
  failure: string;
}) {
  const end = React.useRef<HTMLDivElement>(null);
  const {
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
    error,
  } = pages;
  /*
   * Watched afresh each time a page lands. An observer reports only a change, so one left in place
   * says nothing when the end is still in view after the rows grew, and the list would stop short
   * on a tall screen.
   */
  const landed = pages.data?.pages.length ?? 0;

  React.useEffect(() => {
    const element = end.current;
    if (
      !element ||
      landed === 0 ||
      !hasNextPage ||
      isFetchingNextPage ||
      isFetchNextPageError ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting))
          void fetchNextPage({ cancelRefetch: false });
      },
      { rootMargin: "0px 0px 600px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    landed,
  ]);

  if (!hasNextPage) return null;
  if (isFetchNextPageError)
    return (
      <div className="mt-4 flex flex-col items-start gap-3">
        <p className="text-destructive text-sm" role="alert">
          {loadFailure(error, error?.message || failure)}
        </p>
        <Button
          onClick={() => void fetchNextPage()}
          size="sm"
          variant="outline"
        >
          Try again
        </Button>
      </div>
    );
  return <div aria-hidden="true" data-testid="directory-more" ref={end} />;
}

/**
 * "Needs a key from 1Password" on an app that takes a key typed in, so nobody who expected a
 * sign-in is surprised at Connect. Drawn whether or not the app is added: the person connecting
 * reads this list too. Draws nothing for an app you sign in to.
 */
export function KeyNeededNote({ app }: { app: DirectoryApp }) {
  const line = keyNeededLine(app);
  if (!line) return null;
  return (
    <p
      className="flex items-center gap-1 text-muted-foreground text-xs"
      data-testid="key-needed"
    >
      <IconKey aria-hidden="true" className="size-3.5 shrink-0" />
      {line}
    </p>
  );
}

/**
 * Why an app the directory lists can't be connected on this OpenBot, in the server's words, on a row
 * that offers nothing to press. FOUND IN DOGFOODING (DocuSign): an app nobody here can connect was
 * offered to connect, and the press was refused.
 */
export function UnavailableNote({ said }: { said: string }) {
  return (
    <p className="text-muted-foreground text-xs" data-testid="not-available">
      {said}
    </p>
  );
}

/** The warning on a row, shown before Add is pressed. Draws nothing when there is none. */
export function CoverageNote({ app }: { app: DirectoryApp }) {
  const warning = coverageWarning(app);
  if (!warning) return null;
  return (
    <p className="text-muted-foreground text-xs" data-testid="coverage-warning">
      {warning}
    </p>
  );
}

/** The breadth line on a row, shown before Add is pressed. Draws nothing when there is none. */
export function BreadthNote({ app }: { app: DirectoryApp }) {
  const breadth = consentBreadth(app);
  if (!breadth) return null;
  return (
    <p className="text-muted-foreground text-xs" data-testid="breadth-note">
      {breadth}
    </p>
  );
}

/**
 * Where an added app stands, and the press that moves it on.
 *
 * "Not connected" with Connect beside it until this person's own account is connected, never
 * "Added" on its own: adding an app signs nobody in. The team edition says it is added too, since
 * there the admin added it for everybody and their own account is a separate step.
 */
function DirectoryRowState({
  state,
  drawn,
  name,
  personal,
  onConnect,
  connectLink,
  opening,
  waiting,
}: {
  state: Exclude<DirectoryAppState, { kind: "addable" }>;
  /** The new design's Add connector, whose press is a text link. */
  drawn: boolean;
  name: string;
  personal: boolean;
  onConnect: (() => void) | undefined;
  /** Where Connect goes for an app that takes a key: its page, with the key form. */
  connectLink: LinkOptions | null;
  opening: boolean;
  waiting: boolean;
}) {
  if (state.kind === "loading") return null;
  if (state.kind === "added")
    return <span className="text-muted-foreground text-xs">Added</span>;
  if (state.kind === "connected")
    return (
      <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
        {/* Decorative: the word beside it already says which. */}
        <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
        Connected
      </span>
    );
  return (
    <>
      <span
        className="text-muted-foreground text-xs"
        data-testid="directory-not-connected"
      >
        {personal ? "Not connected" : "Added, not connected"}
      </span>
      {connectLink ? (
        <RowPress
          aria-label={`Connect ${name}`}
          drawn={drawn}
          render={<Link {...connectLink} />}
        >
          Connect
        </RowPress>
      ) : (
        <RowPress
          aria-label={opening || waiting ? undefined : `Connect ${name}`}
          disabled={opening}
          drawn={drawn}
          onClick={onConnect}
        >
          {waiting
            ? `Waiting for ${name}…`
            : opening
              ? "Opening sign-in…"
              : "Connect"}
        </RowPress>
      )}
    </>
  );
}

/**
 * A row's press (Connect, Request). In the new design's Add connector it is the design's text link,
 * "Connect ›", and still a button by its role and name; elsewhere the outline button.
 */
function RowPress({
  drawn,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "size" | "variant"> & {
  drawn: boolean;
}) {
  if (!drawn)
    return (
      <Button {...props} size="sm" variant="outline">
        {children}
      </Button>
    );
  return (
    <Button
      {...props}
      className="-mr-1.5 font-normal text-muted-foreground"
      data-row-press="link"
      size="sm"
      variant="ghost"
    >
      {children}
      <IconChevronRight aria-hidden="true" data-icon="inline-end" />
    </Button>
  );
}

/** Under the row whose sign-in is open: where to finish it, or the link when the tab was blocked. */
function SignInNote({ name, tab }: { name: string; tab: ConnectInNewTab }) {
  if (tab.blockedUrl)
    return (
      <p className="text-xs" role="status">
        This browser blocked the tab.{" "}
        <a
          className="underline underline-offset-2"
          href={tab.blockedUrl}
          rel="noreferrer"
          target="_blank"
        >
          Open {name}'s sign-in
        </a>
        .
      </p>
    );
  if (tab.waiting)
    return (
      <p className="text-muted-foreground text-xs" role="status">
        Finish signing in to {name} in the tab that opened.
      </p>
    );
  if (tab.unfinished && !tab.pending)
    return (
      <p className="text-xs" data-sign-in-unfinished role="status">
        The sign-in didn't finish, so {name} isn't connected.
      </p>
    );
  return null;
}
