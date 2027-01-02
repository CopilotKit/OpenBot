import { formatDateTime } from "@openbot/shared/time-text";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createFileRoute,
  useLocation,
  useParams,
} from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { ConnectRefusedNotice } from "@/components/connections/connect-refused-notice";
import {
  ConnectorAccessRows,
  ConnectorAccountRow,
  DisconnectAccountButton,
} from "@/components/connections/connector-access";
import { IdentityConnectionPage } from "@/components/connections/identity-connection-page";
import {
  IconAppsOff,
  IconArrowUpRight,
  IconChevronDown,
  IconPlug,
  IconPlugOff,
  IconUsers,
} from "@/components/icons";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { AddedServerRows } from "@/components/manage/added-server-rows";
import { AppToolRows } from "@/components/manage/app-tool-rows";
import { OrganizationAppSwitch } from "@/components/manage/organization-app-switch";
import { PluginPage } from "@/components/manage/plugin-page";
import {
  BrokeredAccountRow,
  NotConnected,
  useBrokeredAccount,
} from "@/components/plugins/brokered-account-row";
import { GrantList } from "@/components/plugins/grant-list";
import { KeyVersionOffer } from "@/components/plugins/key-version";
import { RoutinesConnectionPage } from "@/components/routines/routines-connection-page";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { addedByMe } from "@/lib/apps/added-server";
import { refreshPluginServerMutationOptions } from "@/lib/apps/mutations";
import {
  appSetupQueryOptions,
  appsQueryOptions,
  catalogueQueryOptions,
} from "@/lib/apps/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  BROKER_SIGN_IN_FAILED,
  brokerReportedFailure,
  useBrokerCameBackFailed,
  useDropBrokerReturn,
} from "@/lib/connections/broker-return";
import { useConnectApp } from "@/lib/connections/connect-app";
import { useConnectArrival } from "@/lib/connections/connect-press";
import { disconnectedHere } from "@/lib/connections/disconnected-here";
import { ALWAYS_ON_APP, failing } from "@/lib/connections/rows";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useAppsOpen } from "@/lib/enterprise/apps-open";
import { type Failure, failureSaid, loadFailure } from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { useReturnToReconnectList } from "@/lib/moves/use-moved-apps";
import { withAdmins, yourAdmins } from "@/lib/organizations/admin-names";
import { useOrganizationAdmins } from "@/lib/organizations/queries";
import { useBackAfterConnect } from "@/lib/plugins/connect-return";
import { useConnectionEnding } from "@/lib/plugins/connection-ending";
import { useConsentTab } from "@/lib/plugins/consent-tab";
import { signsInForDirectory } from "@/lib/plugins/directory-state";
import {
  connectAccountMutationOptions,
  disconnectBrokeredMutationOptions,
} from "@/lib/plugins/mutations";
import {
  directoryProvider,
  disconnectSiblingsNotice,
  fromDirectory,
} from "@/lib/plugins/provider-vocabulary";
import {
  connectionSiblingsQueryOptions,
  connectionsQueryOptions,
  type PluginServer,
  personalConnections,
} from "@/lib/plugins/queries";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { searchTextEntry } from "@/lib/search-text";

/**
 * Whether this app is from the directory AND reached AS THIS PERSON.
 *
 * A Shared app is from the directory too, but there is no "your account" here to confirm: the one
 * account is the deployment's, and every Bot holding a grant acts as it regardless of who is asking.
 * Exported so the test for this file can pin the distinction without rendering the page.
 */
export function brokeredFor(server: PluginServer | undefined): boolean {
  /*
   * A FILTER, so it asks whether the app came from the directory at all and needs no service name.
   * Naming the service on this page is a different question and reads getAppSetup, below.
   */
  return (
    server !== undefined &&
    fromDirectory(server) &&
    server.accountMode !== "shared"
  );
}

// Whether the signed-in person is who added an app, as the server compares it.
// The sentence after a disconnect the app couldn't be asked to carry out, shared with the app's page.
export { addedByMe, disconnectedHere };

/** The longest action name this page will repeat back. Real ones are far shorter. */
const MAX_LANDED_ACTION = 200;

/**
 * The action the verifier's redirect says was just authorized, or null.
 *
 * A TRIMMED, BOUNDED NAME AND NOTHING ELSE: it is read off a query string, which anybody can write
 * on this origin, so it is only ever drawn as a quoted name inside this page's own sentence and
 * never as a sentence of its own.
 */
export function landedActionFrom(action: string | undefined): string | null {
  const trimmed = (action ?? "").trim();
  return trimmed.length > 0 && trimmed.length <= MAX_LANDED_ACTION
    ? trimmed
    : null;
}

/** What the landing says about the action somebody has just come back from authorizing. */
export function landedActionNotice(action: string): string {
  return `You just authorized ${action}.`;
}

/**
 * One service, and whether a Bot may read it as you.
 *
 * Its own page rather than a switch on the list, because what a connector needs from a person is not
 * fixed. Drive needs one consent and nothing else; a vendor that scopes access per workspace, or per
 * folder, or asks which of several accounts to use, needs somewhere to ask. This is that somewhere,
 * before there is anything to put in it.
 */
export const Route = createFileRoute("/_authed/_app/connections/$key")({
  component: RouteComponent,
  staticData: { settings: "connectors" },
  /*
   * `?linked=` is how the GitHub account-link callback reports back to GitHub's page: `github` on
   * success, `github-taken` when that account belongs to another OpenBot user, `failed` otherwise.
   *
   * `?action=` is the verifier's redirect saying WHICH action the consent just completed was for,
   * so an app's page can land on it rather than on the app.
   *
   * Each key is omitted when absent rather than set to undefined, which would make `search` a
   * required prop on every Link to this route. Read as text whatever the router parsed it into
   * (`searchText`): an action name made of digits or shaped like JSON arrives as a number or an
   * object, and a `typeof` guard would land the page on the app as though the verifier had never
   * said which action it was.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): { linked?: string; action?: string; connect?: true } => ({
    ...searchTextEntry("linked", search.linked),
    ...searchTextEntry("action", search.action),
    /*
     * `?connect=true` is a link asking for the connect (OpenBot Desktop, the sign-in a browser with
     * no session finishes, an older link): the page lands with its Connect ready, and starts nothing
     * until it is pressed. A press in the app that goes on to the connect carries it in router state
     * instead (lib/connections/connect-press.ts). Read once and dropped.
     */
    ...(search.connect === true || search.connect === "true"
      ? { connect: true as const }
      : {}),
  }),
});

/**
 * GitHub and Slack are accounts this deployment links to a person, not apps an administrator
 * enabled, so they have a page of their own; every other key is an app.
 */
function RouteComponent() {
  const { key } = Route.useParams();
  const { linked, action, connect } = Route.useSearch();
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  /*
   * Held for this visit, keyed on the app: a press that asked for the connect starts it, and a link
   * that asked only readies the Connect. Both dropped below, so a reload or Back starts nothing.
   */
  const arrival = useConnectArrival(
    `/connections/${key}`,
    key,
    connect === true,
  );
  const startConnect = arrival.pressed;
  const navigate = Route.useNavigate();
  const { toDrop } = arrival;
  useEffect(() => {
    if (!toDrop) return;
    // No `state`: the press carried in it goes with it.
    navigate({ search: ({ connect: _c, ...rest }) => rest, replace: true });
  }, [toDrop, navigate]);
  useDropBrokerReturn();
  /*
   * Opened from the reconnect list (`/reconnect/<appId>`, which OpenBot Desktop's move screen opens
   * too): back to the list once this app is connected, and a way back to it until then.
   */
  const returningTo = useReturnToReconnectList();
  /*
   * Opened in a new tab for this app's sign-in, by a Bot's card or a Bot's page: closed, or sent
   * back to where Connect was pressed, once the account is connected.
   */
  useBackAfterConnect(key);
  if (key === "github" || key === "slack") {
    return <IdentityConnectionPage linked={linked} provider={key} />;
  }
  // Routines has nothing to connect or switch: its page says what it is and leads to the routines.
  if (key === ALWAYS_ON_APP) return <RoutinesConnectionPage />;
  /*
   * The personal edition's app page is the whole app: turning it on, your account, its tools and
   * which Bots use them, because one person makes all of those decisions. A per-action
   * authorization (`?action=`) keeps its own page, which is what that flow comes back to.
   */
  if (personal && action === undefined)
    return (
      <PluginPage
        connectReady={arrival.ready}
        pluginKey={key}
        startConnect={startConnect}
      />
    );
  return (
    <AppConnectionPage
      backToList={returningTo === key}
      connectReady={arrival.ready}
      startConnect={startConnect}
    />
  );
}

function AppConnectionPage({
  startConnect,
  connectReady,
  backToList,
}: {
  startConnect: boolean;
  /** A link asked for the connect: its press is focused, and nothing starts until it is pressed. */
  connectReady: boolean;
  backToList: boolean;
}) {
  const { key } = useParams({
    from: "/_authed/_app/connections/$key",
  });
  const { action } = Route.useSearch();
  const paths = useManagePaths();
  /*
   * `?action=` IS READ ONCE HERE AND DROPPED FROM THE URL BELOW, BUT IT FEEDS TWO THINGS.
   *
   * Its only sender is the per-action verifier's redirect (the server), so it is
   * a report of a consent that has just completed — news exactly once. Left in the address bar it is
   * read again on every reload and back-navigation, and "You just authorized X" is redrawn about a
   * consent that may be hours old. That is the omission the Connections list closed for its own
   * three report parameters.
   *
   * It is NOT only the notice, though: the same value marks the matching row of the grant list with
   * `data-landed`, and that list draws only once its own read answers — which can be well after the
   * strip has landed. So the strip is safe only because BOTH readers draw from this snapshot, never
   * from the live search: read live, the notice would vanish with the parameter and the grant list
   * would come up with nothing marked. The mark is the same news as the notice, so it is right for
   * both to outlive the URL for this visit and for both to be gone on a reload.
   *
   * KEYED ON THE APP, so a snapshot taken on one app's page is never repeated on another's should the
   * router keep this component mounted across a change of `$key`.
   */
  const [arrival] = useState(() => ({
    key,
    landedAction: landedActionFrom(action),
  }));
  const navigate = Route.useNavigate();
  /*
   * ONE NAVIGATE, the same shape as the Connections list's: `search` replaces the whole object, so
   * a strip is written as dropping its keys from what is there and keeping the rest, never as a
   * rebuilt object. `linked` belongs to GitHub's page, which is not this one, so `action` is the
   * only one dropped.
   */
  useEffect(() => {
    if (action === undefined) return;
    navigate({ search: ({ action: _a, ...rest }) => rest, replace: true });
  }, [action, navigate]);
  const plugins = useQuery(appsQueryOptions());
  const catalogue = useQuery(catalogueQueryOptions());
  const setup = useQuery(appSetupQueryOptions());
  const connections = useQuery(connectionsQueryOptions());
  // A refusal is kept whole, not as its words, so a hold is drawn calmly (`failureSaid`).
  // An app's broker that sent the person back saying the sign-in failed is said here too.
  const { searchStr } = useLocation();
  const [notice, setNotice] = useState<Failure | null>(() =>
    brokerReportedFailure(searchStr)
      ? { message: BROKER_SIGN_IN_FAILED }
      : null,
  );

  // Embedded in another app's page, the sign-in opens in a tab of its own (lib/plugins/consent-tab.ts).
  const consent = useConsentTab();
  const connect = useMutation({
    ...connectAccountMutationOptions(),
    onError: (thrown: Error) => {
      consent.drop();
      setNotice(thrown);
    },
    /*
     * A full page navigation, not a fetch. The consent screen is the vendor's own and has to be shown
     * to you in your own browser; there is deliberately nothing here that could complete it for you.
     */
    onSuccess: (start) => {
      /*
       * A 200 with no url on it is not a url to follow. Every press that reaches here is on a
       * `user-oauth` catalogue entry, whose half of that route always mints one or refuses — so
       * this is the server having answered something this page does not understand, and saying so
       * is the only honest thing left. Assigning it navigated to a page called `undefined` on this
       * deployment's own origin. See `connectAccountMutationOptions`.
       *
       * `{ connected: true }` is a brokered app's answer and never this half's, so it is the same
       * not-understood answer here.
       */
      const authorizationUrl =
        start !== null && "authorizationUrl" in start
          ? start.authorizationUrl
          : null;
      if (authorizationUrl === null) {
        consent.drop();
        setNotice({
          message:
            "Couldn't start connecting, so nothing was connected. Try again, or ask an admin if it keeps happening.",
        });
        return;
      }
      consent.go(authorizationUrl);
    },
  });

  /*
   * DISCONNECT, for an app OpenBot signs the person in to itself: the same write a directory app's
   * row makes (disconnectApp). The app is asked to end the access where it can be, then OpenBot
   * forgets the sign-in, and the page reads as not connected with Connect offered again. A refusal
   * is said in the notice above the row, and the row stays Connected.
   */
  const queryClient = useQueryClient();
  const drawn = useRedesignDrawn();
  const disconnect = useMutation({
    ...disconnectBrokeredMutationOptions(queryClient),
    onError: (thrown: Error) => setNotice(thrown),
  });
  const [disconnecting, setDisconnecting] = useState(false);

  const entry = catalogue.data?.find((item) => item.key === key);
  const server = (plugins.data ?? []).find((s) => s.id === key);
  const enabled = server !== undefined;
  /*
   * READ THROUGH `personalConnections`, never the raw list: a Shared app's row is the deployment's
   * one standing account, not this person's, and `find` over the unfiltered rows would have handed
   * it to this page as if it were.
   */
  const connection = personalConnections(
    connections.data?.connections ?? [],
  ).find((row) => row.serverId === key);
  /*
   * A SIGN-IN THE VENDOR WITHDREW: the row stands and the grant it points at was revoked. The page
   * read it as connected, offered nothing but Disconnect, and a Reconnect from the reconnect list
   * arrived here and started nothing. It is offered Reconnect, which is Connect's press.
   */
  const withdrawn = connection?.revoked === true;
  /*
   * Asked of the row rather than the catalogue, because a brokered app has no catalogue entry at
   * all: the deployment recorded how it is reached when the app was enabled, and that record is the
   * only thing here that knows.
   */
  const brokered = brokeredFor(server);
  /*
   * THE VENDOR'S NAME, from the active provider and never from a row: a deployment with the key set
   * and nothing enabled has no row, and a row cannot say which broker holds the account.
   */
  const provider = directoryProvider(setup.data);
  /*
   * WHAT A DISCONNECT WOULD ALSO END, asked only while there is an account for it to end. The query
   * is gated on the connection and its answer is read only through the same gate, so a cached answer
   * from before a disconnect is never drawn beside "Connect".
   */
  const ending = useConnectionEnding(key);
  const siblings = useQuery({
    ...connectionSiblingsQueryOptions(key),
    enabled: brokered && connection !== undefined && !ending,
  });
  const siblingsNotice =
    brokered && connection !== undefined && siblings.data
      ? disconnectSiblingsNotice(siblings.data)
      : null;
  /* From the snapshot above and never from the live search, which is stripped. */
  const landedAction = arrival.key === key ? arrival.landedAction : null;
  /*
   * THE GRANT LIST IS DRAWN WHERE THE BROKER AUTHORIZES PER ACTION, read off the declared
   * capability and never off the vendor's name. The server computes `authorizesPerAction` from the
   * same expression authorizeConnectionAction behind the Authorize button gates on, so the list this
   * screen draws and the route its buttons call cannot key on different facts. `provider ===
   * "arcade"` keyed on a different one: the day a broker named arcade is reached with that flow
   * absent, this drew the list and every press 503'd. False on Composio — whose auth config fixes
   * one state for the whole toolkit — so every Composio render is unchanged.
   */
  const perActionGrants = setup.data?.authorizesPerAction ?? false;
  /* Who is asking only matters to a Shared app's Authorize, so it is not read for anything else. */
  const sharedHere = server?.accountMode === "shared";
  const me = useQuery({
    ...currentUserQueryOptions(),
    enabled: perActionGrants && sharedHere,
  }).data;
  const isAdmin = isOrganizationAdmin(me?.role);
  const appNames = [key, server?.title ?? key];
  /*
   * ADMIN'S SWITCH, HERE TOO, for an organization's owner or admin in the team edition: the same row
   * Admin draws for the app, so somebody who runs their own organization (OpenBot Cloud's usual case)
   * removes an app where they added it, without opening Admin. A member sees it only for an app they
   * added while apps are open (`removable`, below).
   */
  const signedIn = useQuery(currentUserQueryOptions());
  const role = signedIn.data?.role;
  /*
   * WHO A MEMBER GOES TO, where this page tells them only an admin can take the step: the app isn't
   * turned on or set up yet, connecting apps isn't set up, or the server refused a Connect in words
   * that name an admin. Read only then, and never for an admin, who is never told to ask one.
   */
  const member =
    paths.edition === "team" &&
    signedIn.isSuccess &&
    !isOrganizationAdmin(role);
  /*
   * APPS OPEN (the organization's switch): a member adds an app nobody has added, as an admin does,
   * and is never told an admin has to turn it on. Locked down, they are.
   */
  const open = useAppsOpen() === true;
  const openToMember = member && open;
  const noticeNamesAdmin = notice !== null && /\badmin\b/i.test(notice.message);
  const notSetUp =
    setup.data !== undefined &&
    !setup.data.directoryAvailable &&
    server !== undefined &&
    fromDirectory(server);
  const notOn =
    plugins.data !== undefined &&
    server === undefined &&
    entry?.auth === "user-oauth";
  const admins = useOrganizationAdmins(
    member && (noticeNamesAdmin || notSetUp || (notOn && !open)),
  );
  /* The server's refusal as it said it, and beside it who the admins are where it names one. */
  const shownNotice: Failure | null = disconnecting
    ? // A refused disconnect is said in the dialog that asked, while it is open.
      null
    : notice !== null && noticeNamesAdmin && yourAdmins(admins)
      ? { message: `${notice.message} ${yourAdmins(admins)}` }
      : notice;
  /*
   * WHO MAY TURN IT OFF: an admin, and while apps are open, the member who added it. Apps open lets a
   * member add an app as an admin does, so the one who added it can take it away again. The server
   * holds the same rule (deleteApp); another member's app is never offered.
   */
  const removable =
    paths.edition === "team" &&
    server !== undefined &&
    (isOrganizationAdmin(role) ||
      (openToMember && addedByMe(server.addedBy, signedIn.data?.email)));
  /*
   * AN ADMIN'S CONNECT ON AN APP NOBODY HAS ADDED adds it for everyone and goes straight on to their
   * own sign-in, the press Connections' tiles make (`useConnectApp`). So does a member's, with apps
   * open; locked down, a member is told an admin has to make it available. An app with no client to
   * sign in against yet goes to Admin's page for it, which is where the client is typed in; a member
   * stays here, where the server's refusal says it has to be set up first.
   */
  const mayAdd =
    paths.edition === "team" && (isOrganizationAdmin(role) || openToMember);
  const connectApp = useConnectApp((app) =>
    openToMember
      ? { to: "/connections/$key", params: { key: app } }
      : paths.plugin(app),
  );
  /*
   * A SERVER ADDED BY ITS ADDRESS HAS NO SWITCH: who it is for, shown to everyone who sees it and
   * changed by whoever the server lets, and Delete, which asks first (`AddedServerRows`). Its switch
   * deleted it when turned off, and read as a choice of who it was for.
   */
  const organizationRows =
    paths.edition === "team" && server?.source === "address" ? (
      <AddedServerRows
        onDeleted={() => navigate({ to: "/connections" })}
        server={server}
      />
    ) : removable && server ? (
      <OrganizationAppSwitch appId={server.id} title={server.title} />
    ) : null;
  /* In the card under the row above it, where the page has one. */
  const switchRow = organizationRows ? (
    <>
      <Separator />
      {organizationRows}
    </>
  ) : null;
  /* As a card of its own, where the page says what it is without one. */
  const switchSection = organizationRows ? (
    <PageSection>
      <PageRows className="mt-0">{organizationRows}</PageRows>
    </PageSection>
  ) : null;

  /*
   * THE SIGN-IN ON ARRIVAL, for an app OpenBot signs in to itself: one added by its address that
   * signs each person in, or a built-in one. The same press as this page's Connect below, made for
   * the person who already pressed Reconnect (`startConnect`). Once per visit, only once every read
   * has answered, and never over an account that is connected and working: over a withdrawn one it
   * is the reconnection. A directory app's row starts its own (`BrokeredAccountRow`).
   */
  const signedInHere =
    entry?.auth === "user-oauth" ||
    (server?.source === "address" && server.signIn === true);
  const signInOnArrival =
    startConnect &&
    plugins.isSuccess &&
    catalogue.isSuccess &&
    setup.isSuccess &&
    connections.isSuccess &&
    enabled &&
    !brokered &&
    !sharedHere &&
    signedInHere &&
    (connection === undefined || withdrawn);
  const signInStarted = useRef(false);
  const { mutate: startSignIn } = connect;
  useEffect(() => {
    if (!signInOnArrival || signInStarted.current) return;
    signInStarted.current = true;
    startSignIn(key);
  }, [signInOnArrival, startSignIn, key]);

  /*
   * A SERVER ADDED BY ITS ADDRESS THAT COULDN'T BE REACHED, with no account behind it: it is kept,
   * and Try again asks it for its tools again. Pressed on its tile (`startConnect`), it is asked once
   * on arrival, the same one press as Reconnect's.
   */
  const unreachable =
    server?.source === "address" && !server.signIn && failing(server);
  const retry = useMutation({
    ...refreshPluginServerMutationOptions(queryClient),
    onError: (thrown: Error) => setNotice(thrown),
  });
  const retryStarted = useRef(false);
  const { mutate: retryNow } = retry;
  useEffect(() => {
    if (!startConnect || !unreachable || retryStarted.current) return;
    retryStarted.current = true;
    retryNow(key);
  }, [startConnect, unreachable, retryNow, key]);

  /* A broker's sign-in that came back failed: said above the row, with Connect again. */
  const brokerFailed = useBrokerCameBackFailed();
  /* Everything the brokered row below reads and does. See `brokered-account-row.tsx`. */
  const brokeredAccount = useBrokeredAccount({
    connectsWith: server?.connectsWith ?? null,
    /* The same capability the grant list below is drawn on: a broker that approves per action takes
       a consent over the connection that stands. */
    reconnectsInPlace: perActionGrants,
    brokered,
    configured: setup.data?.directoryAvailable ?? false,
    recorded: connection !== undefined,
    report: setNotice,
    returnTo: "settings",
    serverId: key,
    shared: sharedHere,
    /*
     * Off the same row `recorded` is read from, and absent where you have never connected this app:
     * with no row there is nothing that could have been checked, which is what the server's own
     * columns default to. The three are optional on the type because that endpoint concatenates two
     * reads and only a brokered row carries them.
     */
    verified: connection?.verified ?? false,
    verifiedAt: connection?.verifiedAt ?? null,
    /*
     * PASSED THROUGH UNFLATTENED, unlike the two above. Their fallbacks are the server's own column
     * defaults, so an absent field and a recorded one mean the same thing; this one's null is the
     * server saying the last check of this key spent nothing, which is a different fact from having
     * been told nothing. Collapsing the two would hand the row a verdict on every page load that
     * has no record behind it.
     */
    probe: connection?.probe,
    /*
     * AND THIS ONE IS FLATTENED AGAIN, because it is a gate and not a verdict. `probe` is the
     * record of what the last check spent and this is whether the app has anything to check with
     * today — two questions, which is why they are two fields: gating the Re-check button on the
     * record left a key nothing was ever spent on unable to ever have anything spent on it. A
     * missing gate and a closed gate are the same gate, so absent collapses to false here where a
     * missing verdict above may not collapse to a null one.
     */
    checkable: connection?.checkable ?? false,
  });
  /*
   * The broker's failed return said with Connect again, only while the directory says the account
   * isn't live, so the address can never make the page claim something the directory doesn't. A
   * key-entry app has no sign-in to start again; it keeps the plain sentence.
   */
  const brokerSaysAgain =
    brokerFailed &&
    !brokeredAccount.connected &&
    brokeredAccount.kind !== "fields";

  /*
   * BOTH READS ARE WAITED FOR, BECAUSE EVERY FACT THE BROKERED ROW BELOW DRAWS COMES FROM THE SECOND
   * ONE. `recorded`, `verified`, `verifiedAt`, `probe` and `checkable` are all off `connection`,
   * and this gated on `plugins` alone — so a connections read still in flight drew the row with the
   * whole of its state defaulted to "you have never connected this".
   */
  if (
    plugins.isPending ||
    catalogue.isPending ||
    setup.isPending ||
    connections.isPending
  ) {
    return <PageShell title="Account">{null}</PageShell>;
  }

  const back = backToList
    ? {
        label: "Connectors to reconnect",
        linkProps: { to: "/reconnect" as const },
      }
    : {
        label: "Connectors",
        linkProps: { to: "/connections" as const },
      };

  /*
   * AND A CONNECTIONS READ THAT FAILED IS SAID RATHER THAN DEFAULTED, WHICH IS WHAT THIS PAGE DID
   * WITH IT.
   *
   * Nothing read `connections.error`, so a 500 from listConnections left `connection`
   * undefined and the row was handed `recorded: false, verified: false, probe: undefined,
   * checkable: false` — a connection nobody has made. For a brokered key app whose last check did
   * not come back clean, that is the exact state this whole feature exists to keep visible: the page
   * dropped the sentence, hid Disconnect AND Re-check, and drew Connect instead. Pressing it opens
   * the form and the route refuses the submission — "you already have an account, disconnect it
   * first" — so the only two controls that could end the state are the two the page just withdrew,
   * and no error text appears anywhere, because `connect.onError` is this route's only error branch.
   *
   * SAID BEFORE THE ROW RATHER THAN INSTEAD OF IT, and the row is not drawn at all: a row whose
   * entire content is connection state has nothing honest to say when that state could not be read.
   */
  if (connections.error) {
    return (
      <PageShell backButton={back} title={server?.title ?? key}>
        <p className="mt-12 text-page-danger text-sm" role="alert">
          {loadFailure(
            connections.error,
            "Couldn't load this connection. Try again in a moment, or ask an admin if it keeps happening.",
          )}
        </p>
      </PageShell>
    );
  }

  /*
   * The same for the plugin list. Every branch below decides what this connector is from it, and
   * without it they concluded there is none: "This is not a service you connect for yourself",
   * about a connector this person may hold right now.
   */
  if (!plugins.data || !catalogue.data || !setup.data) {
    return (
      <PageShell backButton={back} title={key}>
        <p className="mt-12 text-page-danger text-sm" role="alert">
          {loadFailure(
            [plugins.error, catalogue.error, setup.error],
            "Couldn't load this connector. Try again in a moment, or ask an admin if it keeps happening.",
          )}
        </p>
      </PageShell>
    );
  }

  /*
   * AN APP FROM A COMPOSIO DIRECTORY THAT ISN'T SET UP HERE, BEFORE EITHER BRANCH BELOW DRAWS A ROW.
   *
   * The list on the way in no longer offers one, but a link from elsewhere still lands here, and the
   * brokered row's own sentence for this case names an environment variable — an instruction for
   * whoever runs the deployment, read by somebody who cannot act on it. An Arcade directory's app
   * draws its row, whose sentence asks a person to have an admin set it up.
   */
  if (
    server !== undefined &&
    fromDirectory(server) &&
    provider === "composio" &&
    !setup.data.directoryAvailable
  ) {
    return (
      <PageShell backButton={back} title={server.title}>
        <PageEmpty icon={IconPlugOff} title="Not set up yet">
          {withAdmins(
            `An admin has to turn on ${server.title} before anyone can connect it.`,
            admins,
          )}
        </PageEmpty>
      </PageShell>
    );
  }

  /*
   * A SHARED APP, BEFORE THE BROKERED BRANCH BELOW GETS A LOOK AT IT.
   *
   * `brokered` above already reads false for one of these — `brokeredFor` is what pulls a Shared
   * app out of that branch — so without one of its own here it would fall all the way to the
   * `user-oauth` branch and draw "Your account" with a Connect button over an account that is not
   * this person's to connect, confirm or disconnect. There is nothing to decide: the account is the
   * deployment's, every Bot holding a grant already acts as it, and this page says so and stops.
   */
  if (server?.accountMode === "shared") {
    return (
      <PageShell backButton={back} title={server.title}>
        {/*
         * THE LANDING NOTICE BELONGS HERE TOO, because a Shared app's account is the deployment's
         * and the verifier lands BOTH holders on this page. Without it the one flow whose Authorize
         * is admin-only completed a consent at the vendor and came back to a screen that named
         * nothing — the grant list's mark alone, several rows down a search box, is not the page
         * saying what just happened.
         */}
        {landedAction ? (
          <p
            className="text-sm"
            data-landed-action={landedAction}
            role="status"
          >
            {landedActionNotice(landedAction)}
          </p>
        ) : null}

        {/* One fact, so no heading and no actions: there is nothing here for this person to do. */}
        <PageSection>
          <PageRows className="mt-0">
            <Item size="sm">
              <ItemContent>
                <ItemTitle>Shared account</ItemTitle>
                <ItemDescription>
                  Shared by your organization. Bots act as this account.
                </ItemDescription>
              </ItemContent>
            </Item>
            {switchRow}
          </PageRows>
        </PageSection>

        {/* State is shown to everyone; minting a consent is the administrator's act. */}
        {perActionGrants ? (
          <GrantList
            appNames={appNames}
            canAuthorize={isAdmin}
            landedAction={landedAction}
            returnTo="settings"
            serverId={key}
            shared
          />
        ) : null}
        <YourActions appId={key} server={server} />
      </PageShell>
    );
  }

  /*
   * A brokered app, before the catalogue is consulted at all.
   *
   * It has no catalogue entry, so the branch below would find no `entry`, decide the deployment has
   * no connector by that name, and say so under the raw id — about the one connector the list on the
   * way in demonstrably drew a row for. Falling through to the `user-oauth` branch instead is no
   * better: its title and summary are the catalogue's, and there is none.
   */
  /*
   * AN APP THAT CAN ONLY HOLD A SHARED ACCOUNT, NOT YET MADE SHARED. It signs in with this
   * deployment's own client, so there is no account here that is this person's: the server refuses
   * a personal Connect, and this page draws none. Read off the listing's `sharedOnly`, never off the
   * app's name. The list on the way in leaves it out; a link from elsewhere still lands here.
   */
  if (brokered && server?.sharedOnly) {
    return (
      <PageShell
        backButton={back}
        description="This connector is managed for your organization."
        title={server.title}
      >
        <PageEmpty icon={IconUsers} title="Shared account only">
          An admin connects {server.title} once as a shared account and gives it
          to Bots.
        </PageEmpty>
        {switchSection}
      </PageShell>
    );
  }

  if (brokered && server) {
    /* Bound once because the row below is told it twice — once inside the whole disconnected
       sentence and once on its own — and two copies of it would drift. */
    const reassurance = "No Bot can use this as you.";
    /* Where the next step is. Connect asks for the whole app on every broker. Where the broker also
       approves one action at a time, the action list underneath is the other way in, and the
       sentence names both. */
    const trip = perActionGrants
      ? `Connecting takes you to ${server.title} to approve access. You can also authorize only the actions you want below.`
      : `Connecting takes you to ${server.title} to approve access.`;

    return (
      <PageShell
        backButton={back}
        description="Bots use this as you, and see only what you can see."
        title={server.title}
      >
        {shownNotice &&
        !(
          shownNotice.message === BROKER_SIGN_IN_FAILED &&
          (brokerSaysAgain || brokeredAccount.connected)
        ) ? (
          <p className="break-words text-page-danger text-sm" role="alert">
            {failureSaid(shownNotice)}
          </p>
        ) : null}

        {brokerSaysAgain ? (
          <ConnectRefusedNotice
            appKey={key}
            onConnect={brokeredAccount.connect}
            pending={brokeredAccount.connecting}
            text={BROKER_SIGN_IN_FAILED}
          />
        ) : null}

        {landedAction ? (
          <p
            className="text-sm"
            data-landed-action={landedAction}
            role="status"
          >
            {landedActionNotice(landedAction)}
          </p>
        ) : null}

        {/* One decision, so no heading: it would only repeat the row's own title. */}
        <PageSection>
          <PageRows className="mt-0">
            <BrokeredAccountRow
              account={brokeredAccount}
              admins={admins}
              edition={paths.edition}
              connectReady={connectReady}
              reader="person"
              startConnect={startConnect}
              /* Said beside the button rather than after it: disconnecting ends the account at
                 Composio, so what it undoes is not the row here but the grant on your own mailbox,
                 and connecting again is a fresh consent. */
              connectedDescription={`Bots you allow use your ${server.title} as you. Disconnecting removes their access everywhere.`}
              disconnectedDescription={`${reassurance} ${trip}`}
              /* What is true either way. The trip to Composio is not — an app whose key somebody
                 types never leaves this page — but which Bots can read this person's mail is the
                 whole point of the screen and holds for both kinds. */
              disconnectedReassurance={reassurance}
              notice={siblingsNotice ?? undefined}
              provider={provider}
              title={server.title}
            />
            {switchRow}
          </PageRows>
          {/*
           * The same app with its key, for an app the directory lists as a sign-in in place of its
           * key, offered to somebody who may add apps: adding it here connects it, as Browse apps
           * does from Connections.
           */}
          {signsInForDirectory(server) &&
          (paths.edition === "personal" ||
            isOrganizationAdmin(role) ||
            openToMember) ? (
            <KeyVersionOffer appId={key} title={server.title} />
          ) : null}
        </PageSection>

        {perActionGrants ? (
          <GrantList
            appNames={appNames}
            canAuthorize
            landedAction={landedAction}
            returnTo="settings"
            serverId={key}
          />
        ) : null}
        {/* In the new design a connected account's actions are its Tools page, beside Bot access. */}
        {drawn && brokeredAccount.connected ? (
          <ConnectorAccessRows
            appKey={key}
            botCount={connection?.botIds?.length}
          />
        ) : (
          <YourActions appId={key} server={server} />
        )}
      </PageShell>
    );
  }

  /*
   * A vendor that is not reached as a person has nothing here for anybody to decide, and one an
   * administrator has not enabled cannot be consented to — there is no OAuth client behind it. Both
   * say which it is rather than drawing a switch that cannot work.
   */
  /*
   * A server added by its address has no catalogue entry, so the page reads the same three facts off
   * the server: its name, where it lives, and whether each person signs in to it.
   */
  const app =
    entry ??
    (server?.source === "address"
      ? {
          title: server.title,
          vendor: hostOf(server.address ?? ""),
          summary: "",
          auth: server.signIn ? ("user-oauth" as const) : ("none" as const),
        }
      : undefined);

  if (app && server?.source === "address" && app.auth !== "user-oauth") {
    return (
      <PageShell backButton={back} title={app.title}>
        {shownNotice ? (
          <p className="break-words text-page-danger text-sm" role="alert">
            {failureSaid(shownNotice)}
          </p>
        ) : null}
        {unreachable && server ? (
          <PageEmpty
            icon={IconPlug}
            title={`Couldn't reach ${app.title}`}
            action={
              <Button
                autoFocus={connectReady}
                disabled={retry.isPending}
                onClick={() => retry.mutate(key)}
                variant="outline"
              >
                {retry.isPending ? "Trying again…" : "Try again"}
              </Button>
            }
          >
            {`${server.lastError} No Bot can use it until it answers at ${app.vendor}.`}
          </PageEmpty>
        ) : (
          <PageEmpty icon={IconPlug} title="No account needed">
            {server?.visibility === "private"
              ? `Your Bots use ${app.title} as it is. It's at ${app.vendor}.`
              : `Bots use ${app.title} as it is, the same for everybody. It's at ${app.vendor}.`}
          </PageEmpty>
        )}
        {switchSection}
        <YourActions appId={key} server={server} />
      </PageShell>
    );
  }

  if (app?.auth !== "user-oauth") {
    return (
      <PageShell
        backButton={back}
        description="This connector is managed for your organization."
        title={app?.title ?? key}
      >
        <PageEmpty
          icon={app ? IconUsers : IconAppsOff}
          title={app ? "Shared account" : "Connector not found"}
        >
          {app
            ? "Bots use one shared account for this connector."
            : "OpenBot has no connector by that name."}
        </PageEmpty>
        {switchSection}
      </PageShell>
    );
  }

  const disconnectDialog = (
    <ConfirmDialog
      action="Disconnect"
      error={disconnect.error}
      onConfirm={() =>
        disconnect.mutate(key, { onSuccess: () => setDisconnecting(false) })
      }
      onOpenChange={setDisconnecting}
      open={disconnecting}
      pending={disconnect.isPending}
      pendingAction="Disconnecting…"
      title={`Disconnect your ${app.title} account?`}
    >
      <p>
        Bots can't use {app.title} as you anymore. You can connect it again.
      </p>
    </ConfirmDialog>
  );

  /*
   * THE NEW DESIGN'S CONNECTED ACCOUNT: the account, Bot access and Tools as pages of their own, and
   * Disconnect account under them, asked first in the same dialog. A withdrawn sign-in keeps the
   * page below, where Reconnect is.
   */
  if (drawn && connection && !withdrawn) {
    return (
      <PageShell
        backButton={back}
        description={app.summary || undefined}
        title={app.title}
      >
        {shownNotice ? (
          <p className="break-words text-page-danger text-sm" role="alert">
            {failureSaid(shownNotice)}
          </p>
        ) : null}
        <ConnectorAccountRow
          accountName={connection.accountName}
          appId={key}
          logo={server?.logo}
          name={app.title}
        />
        <ConnectorAccessRows
          appKey={key}
          botCount={connection.botIds?.length}
        />
        {switchSection}
        <DisconnectAccountButton
          onClick={() => {
            setNotice(null);
            disconnect.reset();
            setDisconnecting(true);
          }}
          pending={disconnect.isPending}
        />
        {disconnectDialog}
      </PageShell>
    );
  }

  return (
    <PageShell
      backButton={back}
      description={app.summary || undefined}
      title={app.title}
    >
      {shownNotice ? (
        <p className="break-words text-page-danger text-sm" role="alert">
          {failureSaid(shownNotice)}
        </p>
      ) : null}
      {connectApp.error ? (
        <p className="break-words text-page-danger text-sm" role="alert">
          {failureSaid(connectApp.error)}
        </p>
      ) : null}

      {/* One decision, so no heading: it would only repeat the row's own title. */}
      <PageSection>
        <PageRows className="mt-0">
          <Item size="sm">
            <ItemContent>
              {/* Not "Connect your account": the row is also the connected state, and a title has to
                  read for both. */}
              <ItemTitle>Your account</ItemTitle>
              <ItemDescription>
                {!enabled && mayAdd
                  ? `No Bot can use this yet. Connecting makes it available to everyone in the organization and takes you to ${app.vendor} to approve access.`
                  : !enabled
                    ? withAdmins(
                        "Not available yet. An admin has to turn this on first.",
                        admins,
                      )
                    : withdrawn
                      ? `Your ${app.title} account needs reconnecting.`
                      : connection
                        ? "Bots you allow use this as you, and see only what you can see."
                        : disconnect.data?.revocationRequested === false
                          ? disconnectedHere(app.title, app.vendor)
                          : `No Bot can use this as you. Connecting takes you to ${app.vendor} to approve access.`}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {withdrawn ? (
                /* Connect's press over the grant that was withdrawn: the vendor's consent page. */
                <Button
                  autoFocus={connectReady}
                  disabled={connect.isPending}
                  onClick={() => {
                    setNotice(null);
                    consent.claim();
                    connect.mutate(key);
                  }}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {connect.isPending ? "Connecting…" : "Reconnect"}
                  <IconArrowUpRight />
                </Button>
              ) : connection ? (
                /*
                 * A state and a menu, not a switch. Connected is a fact about a grant that lives at
                 * the vendor, and withdrawing it is a deliberate act rather than the other half of a
                 * position — so it is named in a menu instead of being whatever happens when
                 * something slides back.
                 */
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        disabled={disconnect.isPending}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        <span
                          aria-hidden="true"
                          className="size-1.5 rounded-full bg-success"
                        />
                        {disconnect.isPending ? "Disconnecting…" : "Connected"}
                        <IconChevronDown />
                      </Button>
                    }
                  />
                  {/*
                   * `w-auto`, because the default is `w-(--anchor-width)` — the width of the trigger,
                   * which here is a small "Connected" button. Left alone, the one item inside wraps
                   * onto three lines and a destructive action becomes hard to read at the moment it
                   * most needs to be legible.
                   */}
                  <DropdownMenuContent align="end" className="w-auto">
                    <DropdownMenuItem
                      disabled={disconnect.isPending}
                      onClick={() => {
                        setNotice(null);
                        disconnect.reset();
                        setDisconnecting(true);
                      }}
                      className="whitespace-nowrap"
                      variant="destructive"
                    >
                      Disconnect your {app.title} account
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : (
                <>
                  {enabled ? <NotConnected /> : null}
                  {/*
                   * The arrow says this leaves OpenBot. It does: the next thing on screen is the
                   * vendor's own consent page, and a control that navigates away should look like one.
                   */}
                  <Button
                    autoFocus={connectReady}
                    disabled={
                      (!enabled && !mayAdd) ||
                      connect.isPending ||
                      connectApp.pending === key
                    }
                    onClick={() => {
                      setNotice(null);
                      if (enabled) {
                        consent.claim();
                        connect.mutate(key);
                      } else void connectApp.run(key, "connect");
                    }}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    Connect
                    <IconArrowUpRight />
                  </Button>
                </>
              )}
            </ItemActions>
          </Item>
          {switchRow}
        </PageRows>
      </PageSection>

      {disconnectDialog}

      {connection && !withdrawn ? (
        <PageSection
          description={`Review the permissions recorded by ${app.vendor}. They may include fewer permissions than OpenBot requested.`}
          title="Access"
        >
          <PageRows>
            <Item size="sm">
              <ItemContent>
                <ItemTitle>Allowed</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {connection.scope || `${app.vendor} didn't say.`}
                </ItemDescription>
              </ItemContent>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemContent>
                <ItemTitle>Connected</ItemTitle>
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-xs">
                  {formatDateTime(connection.connectedAt)}
                </span>
              </ItemActions>
            </Item>
          </PageRows>
        </PageSection>
      ) : null}
      <YourActions appId={key} server={server} />
    </PageShell>
  );
}

/**
 * The app's actions, each with what the person set it to for every one of their Bots: Always allow,
 * Needs approval, Always ask or Blocked. An action an admin set for everybody shows the admin's level,
 * locked and named as theirs. As Claude's connectors list each tool for a member, within what an
 * Owner allows on Team and Enterprise plans (claude.com/docs, Personal connectors, read 15 Dec 2026).
 * Before, only the personal edition and the admin page had this list, so a member couldn't set one.
 */
function YourActions({
  appId,
  server,
}: {
  appId: string;
  server: PluginServer | undefined;
}) {
  if (!server || server.tools.length === 0) return null;
  return (
    <PageSection title="Actions">
      <AppToolRows
        appId={appId}
        appName={server.title}
        levelsFor="me"
        listed={[]}
        personal={false}
      />
    </PageSection>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
