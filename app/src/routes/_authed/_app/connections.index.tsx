import { notAvailableText } from "@openbot/shared/feature-gates";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import * as React from "react";
import {
  AppsNavigation,
  browseAppsLink,
  useAppsSearch,
} from "@/components/connections/apps-toolbar";
import { ConnectRefusedNotice } from "@/components/connections/connect-refused-notice";
import {
  IconBrandGoogleDrive,
  IconBrandNotion,
  IconCheck,
  IconChevronRight,
  IconLock,
  IconPlug,
  IconPlus,
  IconSearch,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { MovedAppsNotice } from "@/components/moves/moved-apps-notice";
import {
  AppInitial,
  appVendorLogo,
  identityVendorLogo,
  PluginLogo,
} from "@/components/plugins/plugin-logo";
import {
  AddCustomMcpItem,
  PluginsPage,
} from "@/components/plugins/plugins-page";
import { RefusalSaid } from "@/components/plugins/refusal-said";
import { providerIcon } from "@/components/settings/linked-accounts";
import {
  linkedNotice,
  visibleLinkedNotice,
} from "@/components/settings/linked-notice";
import {
  counted,
  SettingsLinkRow,
} from "@/components/settings/settings-link-row";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  appSetupQueryOptions,
  appsQueryOptions,
  catalogueQueryOptions,
} from "@/lib/apps/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { mayAddApps } from "@/lib/auth/roles";
import { useConnectApp } from "@/lib/connections/connect-app";
import { connectFailureNotice } from "@/lib/connections/connect-failure";
import { useOpenAppPage } from "@/lib/connections/open-app-page";
import {
  type ConnectionRow,
  catalogueToAddRows,
  connectionRows,
  isYours,
  needsReconnecting,
  personalConnectionRows,
} from "@/lib/connections/rows";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useAppsOpen } from "@/lib/enterprise/apps-open";
import { appsSettingQueryOptions } from "@/lib/enterprise/queries";
import {
  identityProvidersQueryOptions,
  linkedAccountsQueryOptions,
} from "@/lib/identity/queries";
import { isHeld, loadFailure } from "@/lib/load-failure";
import { keyedLookup } from "@/lib/lookup";
import { useManagePaths } from "@/lib/manage-paths";
import { useReturnToReconnectList } from "@/lib/moves/use-moved-apps";
import { appNameFromKey } from "@/lib/plugins/consent-handoff";
import {
  addedByUrlListedOn,
  brokeredAccountsListedOn,
  serversListedFor,
  sharedAccountsListedOn,
} from "@/lib/plugins/listed";
import { directoryProvider } from "@/lib/plugins/provider-vocabulary";
import {
  connectionsQueryOptions,
  type PluginConnection,
  personalConnections,
} from "@/lib/plugins/queries";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { loadFirstScreen } from "@/lib/route-data";
import { searchTextEntry } from "@/lib/search-text";

/**
 * The services a Bot reads as you.
 *
 * Yours, not the deployment's. An administrator decides which vendors this deployment may reach at
 * all; this is the other half of that decision, and it is one nobody can make for you — there is no
 * endpoint for an administrator to connect an account on somebody's behalf. A Bot calling one of
 * these runs on your own grant, so it sees exactly what you can see and nothing else.
 */
export const Route = createFileRoute("/_authed/_app/connections/")({
  staticData: { arrival: "plugins", settings: "connectors" },
  loader: async ({ context }) => {
    // A router built without the app's context, as some tests build, has nothing to warm.
    if (!context.queryClient) return;
    /*
     * Whether apps are open is read only in the team edition (`useAppsOpen`), and `ensureQueryData`
     * ignores the `enabled` it sets, so the edition is read first. A capabilities read that failed
     * counts as the team edition, as the hook reads it.
     */
    const capabilities = await context.queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined);
    await loadFirstScreen(context.queryClient, [
      appsQueryOptions(),
      catalogueQueryOptions(),
      appSetupQueryOptions(),
      connectionsQueryOptions(),
      deploymentCapabilitiesQueryOptions(),
      // The list stays a skeleton until both answer, so the click must not be the first to ask.
      linkedAccountsQueryOptions(),
      identityProvidersQueryOptions(),
      // Without it the team edition draws the locked-down page first and then opens it up.
      ...(capabilities?.edition !== "personal"
        ? [appsSettingQueryOptions()]
        : []),
    ]);
  },
  component: RouteComponent,
  /*
   * `?connected=` is how the OAuth callback reports back, carrying a server key on success and
   * `failed` otherwise. `?linked=` is the same for the GitHub account-link callback: `github` on
   * success, `github-taken` when that GitHub account belongs to another OpenBot user, `failed`
   * otherwise (see linked-notice.ts). Each is the only channel available: the callback is a
   * redirect from another company's server, so there is no response body to read.
   *
   * The key is omitted rather than set to undefined. Present-but-undefined makes `search` a required
   * prop on every Link to this route, which is a lot of ripple for a parameter only the callback sets.
   *
   * EACH IS READ AS TEXT WHATEVER THE ROUTER PARSED IT INTO (`searchText`): the router JSON-parses
   * search values, so a server key or reason code that happens to be digits or JSON-shaped arrives
   * as a number or an object, and a `typeof` guard would quietly turn the callback's report into
   * no report at all.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    connected?: string;
    reason?: string;
    code?: string;
    app?: string;
    ref?: string;
    authorized?: string;
    linked?: string;
    view?: "catalogue";
  } => ({
    ...(search.view === "catalogue" ? { view: "catalogue" as const } : {}),
    ...searchTextEntry("connected", search.connected),
    /*
     * BESIDE `?connected=failed`: which step of the sign-in failed, the app's own standard code, the
     * app and the reference of the server's log line (lib/connections/connect-failure.ts). Codes
     * only; the words are this build's.
     */
    ...searchTextEntry("reason", search.reason),
    ...searchTextEntry("code", search.code),
    ...searchTextEntry("app", search.app),
    ...searchTextEntry("ref", search.ref),
    /*
     * A CHANNEL OF ITS OWN, BESIDE `?connected=` AND NEVER FOLDED INTO IT. That one is the Composio
     * OAuth callback's and carries a server key or `failed`; this one is the brokered per-action
     * verifier's and carries a reason code. Two senders answering different questions on one
     * parameter is how a notice comes to be drawn for the wrong thing.
     */
    ...searchTextEntry("authorized", search.authorized),
    ...searchTextEntry("linked", search.linked),
  }),
});

/**
 * WHAT THE VERIFIER REFUSED, IN WORDS — AND THE WORDS LIVE HERE AND NOWHERE ELSE.
 *
 * THE SENTENCE NEVER TRAVELS IN THE URL. A message rendered from a query string is a message
 * anybody can author on this deployment's own origin: a link could be sent around carrying whatever
 * sentence its author liked, shown in this page's own voice under this deployment's own address.
 * What travels is an opaque code the server chose from a closed set, and this map is the only place
 * it becomes something a person reads — which is also what keeps one sentence from being maintained
 * in two places that drift apart.
 *
 * AN UNRECOGNISED CODE DRAWS NOTHING, deliberately. A code this build does not know is either
 * somebody probing the parameter or a deployment mid-upgrade, and a generic "something went wrong"
 * for both would be a sentence that tells a person nothing and an invitation to keep trying.
 *
 * A MAP, NOT AN OBJECT, BECAUSE THE KEY COMES OUT OF A URL. An object literal inherits from
 * `Object.prototype`, so an object lookup answers `toString`, `constructor` and `__proto__` with
 * members nobody put here — none of them nullish, so no `?? null` turns them back into "draws
 * nothing", and `Record<string, string>` says they cannot happen so the compiler never asks. What
 * reached the page was a function (an alert with nothing in it) or, for `__proto__`, an object,
 * which React refuses to draw: "Objects are not valid as a React child" took the whole Connected
 * accounts screen down for whoever opened the link. A `Map` holds only what was put in it, so the
 * unrecognised code and the borrowed member are once again the same case, by construction rather
 * than by a list of names to keep out.
 */
export const AUTHORIZATION_NOTICES: ReadonlyMap<string, string> = new Map([
  [
    "no-broker",
    // Not set up where OpenBot runs: said by the one rule (shared/feature-gates.ts), sending nobody to an admin.
    `${notAvailableText("appDirectory")} Nothing was recorded.`,
  ],
  [
    "not-supported",
    "This connector authorizes its actions together. Open its page and choose Connect.",
  ],
  [
    "missing-handle",
    "That link doesn't say which authorization it finishes, so nothing was done. Start again from the connector's page.",
  ],
  [
    "no-attempt",
    "There's no authorization in progress for you to finish. It may have expired, or been started from a different OpenBot account. Start again from the connector's page.",
  ],
  [
    "vendor-unavailable",
    "The service didn't answer when OpenBot tried to finish that authorization, so nothing was recorded. Try the link again in a moment.",
  ],
  [
    "not-your-authorization",
    "That link doesn't match the authorization you have in progress, so nothing was recorded. Finish it in the tab you started it in, or start again from the connector's page.",
  ],
  [
    "not-finished",
    "That authorization hasn't finished yet, so nothing was recorded. Finish it at the service, then open the link again.",
  ],
  [
    "authorization-failed",
    "The service didn't complete that authorization, so nothing was recorded. Start again from the connector's page.",
  ],
  [
    "context-changed",
    "The account changed while the authorization was open, so nothing was recorded. Access given to the old account was removed. Start again from the connector's page.",
  ],
  [
    "name-changed",
    "That authorization was started before an update changed how OpenBot signs you in to the service, so nothing was recorded. Press Connect on the connector's page to start again.",
  ],
  [
    "not-permitted",
    "You can't connect that account anymore, so nothing was recorded. Your access or the connector's setup changed while the authorization was open. Ask an admin if you expected to finish it.",
  ],
  [
    "cancelled",
    "That authorization was cancelled while it was being finished, so nothing was recorded. The access it gave was removed.",
  ],
  [
    "cancelled-left-live",
    "That authorization was cancelled while it was being finished, so nothing was recorded. The access it gave couldn't be removed, so the service may still allow the action you cancelled. To remove it, disconnect your account from the connector's page, then connect again and authorize only what you want.",
  ],
  [
    "not-recorded",
    "Couldn't record that authorization, so nothing was saved. Start again from the connector's page, or ask an admin if it keeps happening.",
  ],
]);

/**
 * The personal edition's words for the codes whose team sentence sends somebody to an admin. It has
 * one person and no admin: they set connecting apps up themselves (Settings, Setup), and nobody else
 * changes what they can reach. Every other code reads the same in both editions.
 */
export const PERSONAL_AUTHORIZATION_NOTICES: ReadonlyMap<string, string> =
  new Map([
    [
      "no-broker",
      `${notAvailableText("appDirectory")} Nothing was recorded. Set it up in Settings under Setup.`,
    ],
    [
      "not-permitted",
      "You can't connect that account anymore, so nothing was recorded. The connector's setup changed while the authorization was open. Start again from the connector's page.",
    ],
    [
      "not-recorded",
      "Couldn't record that authorization, so nothing was saved. Start again from the connector's page, or check OpenBot's logs if it keeps happening.",
    ],
  ]);

/** The sentence for a code the verifier sent back, or null for one this build does not know. */
export function authorizationNoticeFor(
  authorized: string | undefined,
  edition: "team" | "personal" = "team",
): string | null {
  if (!authorized) return null;
  const team = keyedLookup(AUTHORIZATION_NOTICES, authorized) ?? null;
  if (team === null || edition !== "personal") return team;
  return keyedLookup(PERSONAL_AUTHORIZATION_NOTICES, authorized) ?? team;
}

/** The same marks the admin connector list uses: these are the same vendors seen from your side. */
const MARKS: ReadonlyMap<
  string,
  React.ComponentType<{ className?: string }>
> = new Map([
  ["google-drive", IconBrandGoogleDrive],
  ["notion", IconBrandNotion],
]);

/* A Map for the same reason the notices above are one: a lookup answers with what was put in it and
 * nothing a plain object would have inherited, so a catalogue key called `toString` draws the
 * fallback mark rather than handing React `Object.prototype.toString` to render as a component.
 * The read goes through `keyedLookup` so the rule has one home rather than one comment per page;
 * see `app/src/lib/lookup.ts`. A missing key draws the app's initial, in `ConnectionMark`. */
const markFor = (key: string) => keyedLookup(MARKS, key);

function RouteComponent() {
  const {
    connected: outcome,
    reason,
    code,
    app: failedApp,
    ref,
    authorized,
    linked,
    view,
  } = Route.useSearch();
  const drawn = useRedesignDrawn();
  /*
   * ALL THREE READ ONCE HERE, AND ALL THREE DROPPED FROM THE URL BELOW — not just `?linked=`.
   *
   * Every parameter this screen accepts is a report of something that has already happened: the
   * Composio callback's `?connected=`, the brokered verifier's `?authorized=` and the GitHub
   * account-link callback's `?linked=`. A report is news exactly once. Left in the address bar it
   * is read again on every reload and on every back-navigation, so a failure that is minutes old
   * is redrawn as though it had just happened — somebody is told again that their account could
   * not be connected, or that there is no authorization in progress, about an attempt they have
   * since finished successfully. Only `?linked=` was ever cleaned, which is how the other two came
   * to replay.
   *
   * THE SNAPSHOT IS WHAT THE PAGE DRAWS FROM, and it is why the strip can be unconditional. Read
   * live off the search, the notice would vanish the instant the parameter did; held here, the
   * sentence outlives the URL it arrived in. That is what `?linked=` was already doing, and the
   * other two now do it for the same reason rather than by accident.
   */
  /*
   * The verifier's CODE is what is held, not its sentence: the sentence depends on the edition, and
   * the edition may not have been read yet on the first render.
   */
  const [arrival] = React.useState(() => ({
    outcome,
    failure: { reason, code, ref, app: failedApp },
    authorized,
    linked: linkedNotice(linked),
  }));
  /* The same cached list the Linked accounts section reads, so a Disconnect there retracts a success here. */
  const links = useQuery(linkedAccountsQueryOptions());
  const providers = useQuery(identityProvidersQueryOptions());
  const notice = visibleLinkedNotice(arrival.linked, links.data);
  const navigate = Route.useNavigate();
  /*
   * ONE NAVIGATE FOR ALL THREE, never one per parameter. `search` replaces the whole object, so two
   * effects each dropping their own key race: whichever lands second rebuilds from a snapshot taken
   * before the first, and puts the key the first had just removed back.
   */
  React.useEffect(() => {
    if (
      outcome === undefined &&
      failedApp === undefined &&
      reason === undefined &&
      code === undefined &&
      ref === undefined &&
      authorized === undefined &&
      linked === undefined
    ) {
      return;
    }
    navigate({
      search: ({
        connected: _c,
        reason: _r,
        code: _code,
        app: _app,
        ref: _ref,
        authorized: _a,
        linked: _l,
        ...rest
      }) => rest,
      replace: true,
    });
  }, [outcome, failedApp, reason, code, ref, authorized, linked, navigate]);
  /*
   * A browser's sign-in can come back here (`?connected=<key>`): an app opened from the reconnect
   * list goes back to the list once it is connected. `?connected=failed` connects nothing, so the
   * person stays here with the failure said, and the notice below is the way back to the list.
   */
  useReturnToReconnectList();
  const browsing = view === "catalogue";
  const [search, setSearch] = useAppsSearch();
  const apps = useQuery(appsQueryOptions());
  const catalogue = useQuery(catalogueQueryOptions());
  const setup = useQuery(appSetupQueryOptions());
  /* The three reads the apps on this page come from, waited for and failed together. */
  const appReads = [apps, catalogue, setup];
  const appsError = appReads.find((read) => read.error)?.error ?? null;
  const appsFetching = appReads.some((read) => read.isFetching);
  const connections = useQuery(connectionsQueryOptions());

  /*
   * ONLY THE PERSON'S OWN. A Shared app's row is the deployment's, not this person's, and the
   * "Connected" badge this set feeds would otherwise tell them they hold an account they don't.
   */
  const connected = new Set(
    personalConnections(connections.data?.connections ?? []).map(
      (row) => row.serverId,
    ),
  );
  /* Of those, the ones to reconnect: their tiles say Reconnect, and pressing one starts it. */
  const reconnect = new Set(
    personalConnections(connections.data?.connections ?? [])
      .filter(needsReconnecting)
      .map((row) => row.serverId),
  );
  const added = new Set((apps.data ?? []).map((s) => s.id));

  /*
   * Only vendors reached as a person, and only ones an administrator has enabled.
   *
   * A vendor with a shared token has nothing for you to decide: it answers the same for everybody,
   * so listing it here would offer a choice you do not have. And a vendor nobody has enabled cannot
   * be connected at all, because there is no OAuth client to consent against.
   */
  const yours = (catalogue.data ?? []).filter(
    (entry) => entry.auth === "user-oauth" && added.has(entry.key),
  );

  /*
   * Brokered apps belong here for the same reason the OAuth ones do: they answer as you.
   *
   * The filter above names the catalogue's `user-oauth` kind, which a brokered row cannot have
   * because it has no catalogue entry at all — so the one connector that is nothing but per-person
   * accounts was the one this page never listed.
   *
   * EXCEPT THE ONES THAT NEED NO ACCOUNT, WHICH IS THE SAME RULE THE `user-oauth` FILTER ABOVE IS.
   * That one keeps out a vendor with a shared token because it "has nothing for you to decide"; a
   * Composio `NO_AUTH` app has exactly as little, one layer further in. There is no account to make:
   * connectApp refuses to create one and the call gate lets it through with no row, so
   * a row for it here can never turn green. What an admin enabling Hacker News put on every
   * person's page was a permanently grey "Not connected" that reads as an unfinished task, opening
   * a page that says the app needs no account and draws no button — the list and the page it opens
   * contradicting each other, with the list the more believable of the two.
   *
   * ASKED OF THE APP'S `connectsWith`, which this read already carries and the detail route already
   * consumes. Anything that is not `nothing` is an app somebody connects, one OpenBot couldn't read
   * included: such an app is far likelier to take a key or a sign-in, and dropping it here would
   * hide a connection somebody does have.
   */
  const listed =
    apps.data && setup.data
      ? serversListedFor({
          servers: apps.data,
          directoryAvailable: setup.data.directoryAvailable,
          directoryProvider: directoryProvider(setup.data),
        })
      : [];
  /*
   * THE PERSONAL EDITION LISTS EVERY APP HERE, added or not, because the one person is the one who
   * adds it: a tile's press adds the app and connects it in one go (`useConnectApp`).
   */
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  /** Undefined until it answers, and on a failed read: neither edition's guidance is assumed. */
  const edition = capabilities.data?.edition;
  const personal = edition === "personal";
  /*
   * A server added by its address is added for everyone in the organization, so only an admin adds
   * one (the personal edition's one person is its admin). Nobody else is offered a button the server
   * would refuse.
   */
  const role = useQuery(currentUserQueryOptions()).data?.role;
  /*
   * WHO ADDS AN APP, decided by the one rule the app has for it (`mayAddApps`: an owner or
   * an admin of the organization being worked in), which is the server's `admin` too. On OpenBot
   * Cloud that is usually the one person who made their own organization, and they add and connect
   * an app here in one press, never by way of Admin. With apps open (the organization's switch) a
   * member adds and connects in the same press; locked down, a member asks an admin for it.
   */
  const open = useAppsOpen();
  const openTeam = edition === "team" && open === true;
  const mayAdd = mayAddApps(personal, role) || openTeam;

  const connectApp = useConnectApp();
  const paths = useManagePaths();
  // Only installations with a directory get the Browse connectors tab.
  const provider = directoryProvider(setup.data);
  const directoryAvailable = setup.data?.directoryAvailable ?? false;
  const authorizationNotice = authorizationNoticeFor(
    arrival.authorized,
    paths.edition,
  );
  /*
   * WHAT FAILED, WHEN THE SIGN-IN CAME BACK WITHOUT A CONNECTION. The app is named the way this
   * person's own list names it; an id their list doesn't hold is never drawn, so the address can't
   * put a name of its choosing into the sentence.
   */
  const connectFailure =
    arrival.outcome === "failed"
      ? connectFailureNotice(
          arrival.failure,
          arrival.failure.app
            ? (apps.data?.find((server) => server.id === arrival.failure.app)
                ?.title ??
                catalogue.data?.find(
                  (entry) => entry.key === arrival.failure.app,
                )?.title ??
                appNameFromKey(arrival.failure.app))
            : null,
          paths.edition,
        )
      : null;
  /*
   * WHERE CONNECTING AGAIN CAN HELP, ONE PRESS STARTS IT FROM HERE, rather than leaving the person
   * to find the app and start over. Only for an app this person's list holds (a key off the address
   * that names nothing here offers nothing to press), and only while it still isn't connected.
   */
  const retryApp =
    connectFailure?.retry &&
    arrival.failure.app &&
    apps.data?.some((server) => server.id === arrival.failure.app)
      ? arrival.failure.app
      : null;
  const failureResolved =
    arrival.failure.app !== undefined && connected.has(arrival.failure.app);
  const query = search.trim().toLocaleLowerCase();
  const rows = personal
    ? personalConnectionRows({
        catalogue: catalogue.data ?? [],
        added,
        brokered: brokeredAccountsListedOn(listed),
        byUrl: addedByUrlListedOn(listed),
        connected,
        reconnect,
        links: links.data ?? [],
        providers: providers.data,
      })
    : connectionRows({
        catalogue: yours,
        brokered: brokeredAccountsListedOn(listed),
        shared: sharedAccountsListedOn(listed),
        byUrl: addedByUrlListedOn(listed),
        connected,
        reconnect,
        links: links.data ?? [],
        providers: providers.data,
      });
  // Only apps nobody has added: an added one is under Your apps whatever its state (`isYours`).
  const available = rows.filter((row) => !isYours(row));
  if (openTeam)
    available.push(
      ...catalogueToAddRows({
        catalogue: catalogue.data ?? [],
        added,
        connected,
      }),
    );
  const connectionsInUse = rows.filter(
    (row) =>
      isYours(row) ||
      (row.mark.kind === "provider" &&
        links.data?.some((link) => link.provider === row.key)),
  );
  const matching = (browsing ? available : connectionsInUse)
    .filter((row) =>
      `${row.title} ${row.summary}`.toLocaleLowerCase().includes(query),
    )
    .sort(
      (a, b) =>
        Number(b.state === "needs_reconnect") -
          Number(a.state === "needs_reconnect") ||
        a.title.localeCompare(b.title),
    );
  const canBrowse = directoryAvailable || available.length > 0 || browsing;
  /*
   * The apps decide whether there is a list at all, and the account links only add to it: a failed
   * links read costs the GitHub and Slack rows and says so, not the whole page.
   */
  const loading =
    appReads.some((read) => read.isPending) ||
    connections.isPending ||
    links.isPending ||
    providers.isPending ||
    // Which rows there are depends on the edition, so the team list never flashes before the personal one.
    capabilities.isPending ||
    // And on whether apps are open, so a slow read never draws the locked-down page and then opens it.
    open === undefined;
  const count =
    !loading && !appsError && !connections.error ? matching.length : undefined;
  return (
    <PluginsPage
      active="apps"
      add={mayAdd ? <AddCustomMcpItem /> : undefined}
      /*
       * The new design's one Add connector: a row right under the title, over the search and the
       * accounts, as the design's connectors scene has it; not tabs or a toolbar button. It opens
       * the directory (where a custom MCP connector is added too), or, with nothing to browse,
       * adding one by its address for whoever may add. The tabs stay while browsing, the way back
       * to the accounts.
       */
      before={
        drawn && !browsing && (canBrowse || mayAdd) ? (
          <PageSection>
            <PageRows>
              <SettingsLinkRow
                icon={IconPlus}
                link={
                  canBrowse
                    ? browseAppsLink(directoryAvailable ? provider : null)
                    : { to: "/connections/new" }
                }
                title="Add connector"
              />
            </PageRows>
          </PageSection>
        ) : undefined
      }
      onSearch={setSearch}
      search={search}
    >
      {canBrowse && (!drawn || browsing) && (
        <AppsNavigation
          provider={directoryAvailable ? provider : null}
          browsing={browsing}
          count={count}
          search={search}
        />
      )}
      {/*
       * For `?connected=` only the failure is worth saying. A success needs no sentence: the row it
       * came back to now reads "Connected", which is the same news told by the thing it is news
       * about. `?linked=` is different and says both outcomes, through `linkedNotice` below.
       */}
      {connectFailure && !failureResolved ? (
        <ConnectRefusedNotice
          appKey={arrival.failure.app}
          className="mt-4"
          onConnect={
            retryApp
              ? () => void connectApp.run(retryApp, "connect")
              : undefined
          }
          pending={retryApp !== null && connectApp.pending === retryApp}
          reference={connectFailure.reference}
          text={connectFailure.text}
        />
      ) : null}
      {notice ? (
        notice.tone === "error" ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {notice.text}
          </p>
        ) : (
          <p className="mt-4 text-sm text-muted-foreground" role="status">
            {notice.text}
          </p>
        )
      ) : null}
      {/*
       * The brokered per-action verifier's own channel. It lands here rather than on an app's page
       * because three of its refusals have no app to name, and a notice that sometimes appears one
       * level in and sometimes here would be a notice people learn to look for in two places.
       */}
      {authorizationNotice ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {authorizationNotice}
        </p>
      ) : null}
      {connectApp.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          <RefusalSaid error={connectApp.error} />
        </p>
      ) : null}
      {/* What a move to OpenBot Cloud left to connect again, and the way to the list of it. */}
      <MovedAppsNotice />
      <PageSection
        className={canBrowse && !drawn ? "mt-4" : undefined}
        count={canBrowse || drawn ? undefined : count}
        title={
          drawn && !browsing
            ? "Connected accounts"
            : canBrowse
              ? undefined
              : "Your connectors"
        }
      >
        {/*
         * BOTH APP READS DECIDE THIS. Apps that loaded (listApps, the catalogue, getAppSetup) beside a
         * listConnections that failed would leave the `connected` set empty and every row
         * asserting "Connect" over accounts somebody already has, so either failure is one sentence:
         * nothing is listed rather than a list that may be wrong.
         */}
        {loading ? (
          <ConnectionsLoading />
        ) : appsError || connections.error ? (
          /*
           * A failed read is not missing setup, so Retry comes first. Only the team edition has an
           * admin to ask; a personal owner is pointed at Setup, which is theirs.
           */
          <div className="mt-4 flex flex-col items-start gap-3" role="alert">
            <p className="text-destructive text-sm">
              {loadFailure(
                [...appReads.map((read) => read.error), connections.error],
                edition === "team"
                  ? "Couldn't load your connectors. Try again, or ask an admin if it keeps happening."
                  : edition === "personal"
                    ? "Couldn't load your connectors. Try again, or check Setup if it keeps happening."
                    : "Couldn't load your connectors. Try again.",
              )}
            </p>
            <div className="flex gap-2">
              <Button
                disabled={appsFetching || connections.isFetching}
                onClick={() => {
                  for (const read of appReads)
                    if (read.error) void read.refetch();
                  if (connections.error) void connections.refetch();
                }}
                size="sm"
                variant="outline"
              >
                {appsFetching || connections.isFetching ? "Retrying…" : "Retry"}
              </Button>
              {edition === "personal" ? (
                <Button
                  render={<Link to="/settings/setup" />}
                  size="sm"
                  variant="ghost"
                >
                  Open Setup
                </Button>
              ) : null}
            </div>
          </div>
        ) : matching.length > 0 ? (
          drawn ? (
            <ConnectionRows
              connectApp={connectApp}
              mine={personalConnections(connections.data?.connections ?? [])}
              rows={matching}
            />
          ) : (
            <ConnectionGrid rows={matching} connectApp={connectApp} />
          )
        ) : query ? (
          <PageEmpty icon={IconSearch} title="No matches">
            Nothing matches “{search.trim()}”. Clear the search to see them all.
          </PageEmpty>
        ) : (
          <PageEmpty
            icon={IconPlug}
            title={browsing ? "No available connectors" : "No connectors yet"}
            action={
              !browsing && canBrowse ? (
                <Button
                  render={
                    <Link
                      {...browseAppsLink(directoryAvailable ? provider : null)}
                    />
                  }
                  variant="outline"
                >
                  Browse connectors
                </Button>
              ) : !canBrowse && personal ? (
                <Button
                  render={<Link to="/settings/setup" />}
                  variant="outline"
                >
                  Open Setup
                </Button>
              ) : undefined
            }
          >
            {browsing
              ? "Available connectors will appear here."
              : canBrowse
                ? "Browse connectors to connect your first account."
                : personal
                  ? "Open Setup to configure connectors for this OpenBot."
                  : "Connectors show up here once an admin turns them on."}
          </PageEmpty>
        )}
        {/*
         * OpenBot holding off (a move, a brief outage) is said once: when the list above already
         * says it, the same sentence is not said again for GitHub and Slack.
         */}
        {(links.error || providers.error) &&
        !(
          !loading &&
          (appsError || connections.error) &&
          isHeld([...appReads.map((read) => read.error), connections.error]) &&
          isHeld([links.error, providers.error])
        ) ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {loadFailure(
              [links.error, providers.error],
              "Couldn't load GitHub and Slack, so they aren't listed. Try again in a moment.",
            )}
          </p>
        ) : null}
      </PageSection>
      {/*
       * The rest of what a Bot signs in with. Saved logins and keys live in the Vault, under
       * Settings; this row is a way in from beside the apps that use them.
       */}
      {!browsing && (
        <PageSection>
          <Item
            className="flex-nowrap bg-card"
            variant="outline"
            render={<Link to="/settings/vault" />}
            size="sm"
          >
            <ItemMedia variant="icon">
              <IconLock aria-hidden="true" />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Vault</ItemTitle>
              <ItemDescription>
                {personal
                  ? "Your saved logins and the keys your connectors and models use."
                  : "Website logins you saved when signing a Bot in."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </ItemActions>
          </Item>
        </PageSection>
      )}
    </PluginsPage>
  );
}

/**
 * Tiles two across, where every other list is one `PageRows` card of divided rows. The accepted
 * exception: connections are apps you pick out by their mark, so they are laid out as tiles rather
 * than read down as a list. In the personal edition, pressing a tile that is not in use connects or
 * adds it.
 */
function ConnectionGrid({
  rows,
  connectApp,
}: {
  rows: ConnectionRow[];
  connectApp: ReturnType<typeof useConnectApp>;
}) {
  /*
   * RECONNECT IS ONE PRESS: the connector's page opens with its connect started (the sign-in, or the key
   * form over a key the app didn't take), and the tile stays here saying Connecting… until that page
   * can draw. It used to open the page as it was, where a second press began it.
   */
  const appPage = useOpenAppPage();
  return (
    <div className="grid grid-cols-1 gap-3 @min-[36rem]:grid-cols-2">
      {rows.map((row) => {
        // An app of the person's own to reconnect; a linked account (GitHub, Slack) opens its page.
        // An app added here that you haven't connected yet, of any kind, is the same one press:
        // its page opens with the sign-in started (or the key form, for an app that takes a key).
        // A personal tile names its own press (`action`), which connects in place.
        const reconnects =
          (row.state === "needs_reconnect" && row.mark.kind !== "provider") ||
          (row.added === true &&
            row.notConnected === true &&
            row.action === undefined);
        return (
          <ConnectionItem
            key={row.key}
            onPress={
              reconnects
                ? () => void appPage.open(row.key, true)
                : row.state === "available" &&
                    (row.action === "connect" || row.action === "add")
                  ? () =>
                      void connectApp.run(
                        row.key,
                        row.action as "connect" | "add",
                      )
                  : undefined
            }
            pending={
              connectApp.pending === row.key || appPage.opening === row.key
            }
            row={row}
          />
        );
      })}
    </div>
  );
}

/**
 * THE NEW DESIGN'S CONNECTED ACCOUNTS (scene connectors): one row per connector, its mark in a
 * 37px tile, its name, and where it stands, opening its page or making the same one press the tiles
 * make. The design also names the account and how many Bots use it; the server sends neither yet,
 * so neither is drawn.
 */
function ConnectionRows({
  rows,
  connectApp,
  mine,
}: {
  rows: ConnectionRow[];
  connectApp: ReturnType<typeof useConnectApp>;
  /** The person's own connections: who each account is, and the Bots that can use it. */
  mine: PluginConnection[];
}) {
  const appPage = useOpenAppPage();
  const own = new Map(
    mine.map((connection) => [connection.serverId, connection]),
  );
  return (
    <PageRows>
      {rows.map((row, index) => {
        const reconnects =
          (row.state === "needs_reconnect" && row.mark.kind !== "provider") ||
          (row.added === true &&
            row.notConnected === true &&
            row.action === undefined);
        const onPress = reconnects
          ? () => void appPage.open(row.key, true)
          : row.state === "available" &&
              (row.action === "connect" || row.action === "add")
            ? () =>
                void connectApp.run(row.key, row.action as "connect" | "add")
            : undefined;
        const pending =
          connectApp.pending === row.key || appPage.opening === row.key;
        // Who the account is and how many Bots use it, only where the server says (design: email, "3 Bots").
        const connection =
          row.state === "connected" ? own.get(row.key) : undefined;
        const account = connection?.accountName ?? null;
        const bots = connection?.botIds?.length;
        return (
          <React.Fragment key={row.key}>
            {index > 0 ? <Separator /> : null}
            <Item
              data-testid={
                row.directoryEntryId
                  ? `directory-${row.key}`
                  : `account-${row.key}`
              }
              render={
                onPress ? (
                  <button disabled={pending} onClick={onPress} type="button" />
                ) : row.requested ? undefined : (
                  <Link params={{ key: row.key }} to="/connections/$key" />
                )
              }
              size="sm"
            >
              <ItemMedia>
                <span
                  aria-hidden="true"
                  className="flex size-9.25 items-center justify-center rounded-lg bg-page-pale [&>img]:size-5.25 [&>svg]:size-5.25"
                >
                  <ConnectionMark mark={row.mark} name={row.title} />
                </span>
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="block w-auto truncate">
                  {row.title}
                </ItemTitle>
                <ItemDescription>
                  {pending
                    ? PENDING_LABEL[row.action ?? "connect"]
                    : (account ?? connectionWords(row))}
                </ItemDescription>
              </ItemContent>
              {!onPress && !row.requested ? (
                <ItemActions>
                  {bots === undefined ? null : (
                    <span data-slot="item-value">
                      {counted(bots, "Bot", "Bots")}
                    </span>
                  )}
                  <IconChevronRight className="icon-chevron-right size-4 text-muted-foreground" />
                </ItemActions>
              ) : null}
            </Item>
          </React.Fragment>
        );
      })}
    </PageRows>
  );
}

/** Where a connector stands, in the words its row says under its name. */
function connectionWords(row: ConnectionRow): string {
  if (row.state === "connected") return row.noAccount ? "On" : "Connected";
  if (row.state === "team") return "Shared account";
  if (row.requested) return "Requested";
  if (row.state === "needs_reconnect")
    return row.failing ? "Needs attention · Try again" : "Needs attention";
  if (row.action === "request") return "Request access";
  if (row.action === "setup") return "Set up";
  return row.notConnected ? "Not connected" : "Connect account";
}

/**
 * The page's shape before the apps and your accounts have both answered: a grid
 * of tiles as tall as real ones. No tile says Connect or Connected until both reads are in, so an
 * account you have is never shown as one you don't.
 */
function ConnectionsLoading() {
  return (
    <div aria-label="Loading your connectors" role="status">
      <div aria-hidden="true">
        <div className="grid grid-cols-1 gap-3 @min-[36rem]:grid-cols-2">
          {["a", "b", "c", "d"].map((key) => (
            <Card className="flex min-h-14 items-center gap-3 px-3" key={key}>
              <Skeleton className="size-8 rounded-md motion-reduce:animate-none" />
              <Skeleton className="h-3.5 w-28 motion-reduce:animate-none" />
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * One connection: its mark, its name, one line, and where it stands. Opens its own page, or, given
 * `onPress`, is the press that connects it (the personal edition's Connect and Add).
 */
function ConnectionItem({
  row,
  onPress,
  pending = false,
}: {
  row: ConnectionRow;
  onPress?: () => void;
  pending?: boolean;
}) {
  return (
    <Item
      className="grid min-w-0 grid-cols-[auto_1fr] gap-x-3 gap-y-3 bg-card p-4 text-left"
      data-testid={
        row.directoryEntryId ? `directory-${row.key}` : `account-${row.key}`
      }
      /*
       * A tile asked for and waiting draws as a plain tile, like Shared account: nothing to press,
       * and never a disabled button, which faded the whole tile and its mark.
       */
      render={
        onPress ? (
          <button disabled={pending} onClick={onPress} type="button" />
        ) : row.requested ? undefined : (
          <Link params={{ key: row.key }} to="/connections/$key" />
        )
      }
      size="sm"
      variant="outline"
    >
      <span
        aria-hidden="true"
        className="flex size-9 items-center justify-center rounded-md bg-muted/40 [&>img]:size-8 [&>svg]:size-7"
      >
        <ConnectionMark mark={row.mark} name={row.title} />
      </span>
      <ItemContent className="min-w-0 gap-0.5">
        <ItemTitle className="block w-auto truncate">{row.title}</ItemTitle>
        {row.summary ? (
          <ItemDescription className="truncate text-sm" title={row.summary}>
            {row.summary}
          </ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions className="col-span-2 justify-between border-t pt-2">
        {row.state === "needs_reconnect" && (
          <span className="text-xs text-warning">Needs attention</span>
        )}
        <ConnectionStateLabel pending={pending} row={row} />
        {!onPress && !row.requested && row.state !== "needs_reconnect" && (
          <IconChevronRight className="size-4 text-muted-foreground" />
        )}
      </ItemActions>
    </Item>
  );
}

function ConnectionMark({
  mark,
  name,
}: {
  mark: ConnectionRow["mark"];
  name: string;
}) {
  if (mark.kind === "logo") return <PluginLogo logo={mark.logo} name={name} />;
  // GitHub in its own bundled mark; Slack, with none bundled, keeps its icon.
  if (mark.kind === "provider" && identityVendorLogo(mark.provider)) {
    const Icon = providerIcon(mark.provider);
    return (
      <PluginLogo
        fallback={<Icon className="size-4" />}
        logo={identityVendorLogo(mark.provider)}
        name={name}
      />
    );
  }
  if (mark.kind === "catalogue" && appVendorLogo(mark.key))
    return <PluginLogo logo={appVendorLogo(mark.key)} name={name} />;
  const Mark =
    mark.kind === "provider" ? providerIcon(mark.provider) : markFor(mark.key);
  if (!Mark) return <AppInitial name={name} />;
  return <Mark className="size-4" />;
}

/**
 * Where a tile stands, or the word for what pressing it does. An app that needs no account says
 * Connect too: the press is for using the app, and adding it is never a step of its own.
 */
const ACTION_LABEL = {
  connect: "Connect",
  add: "Connect",
  setup: "Set up",
  request: "Request",
};
const PENDING_LABEL = {
  connect: "Connecting…",
  add: "Connecting…",
  setup: "Connecting…",
  request: "Requesting…",
};

function ConnectionStateLabel({
  row,
  pending,
}: {
  row: ConnectionRow;
  pending: boolean;
}) {
  const { state } = row;
  if (state === "connected") {
    return (
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        <IconCheck aria-hidden="true" className="size-3.5 text-success" />
        {row.noAccount ? "On" : "Connected"}
      </span>
    );
  }
  if (state === "team") {
    return (
      <span className="text-xs text-muted-foreground">Shared account</span>
    );
  }
  // Asked for, and waiting on an admin: said in words, as Shared account is, with nothing to press.
  if (row.requested) {
    return <span className="text-xs text-muted-foreground">Requested</span>;
  }
  const pill = (
    <span className="rounded-full bg-muted px-3 py-1 text-xs font-medium">
      {pending
        ? PENDING_LABEL[row.action ?? "connect"]
        : state === "needs_reconnect"
          ? row.failing
            ? "Try again"
            : "Reconnect"
          : ACTION_LABEL[row.action ?? "connect"]}
    </span>
  );
  // Added and not signed in to: said in words, beside the press that connects it.
  if (state === "available" && row.notConnected && !pending) {
    return (
      <span className="flex items-center gap-2">
        <span
          className="text-xs text-muted-foreground"
          data-testid="tile-not-connected"
        >
          Not connected
        </span>
        {pill}
      </span>
    );
  }
  return pill;
}
