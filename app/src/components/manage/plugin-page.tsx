import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import * as React from "react";
import { useEffect, useRef, useState } from "react";
import {
  ASK_BEFORE_LABELS,
  ASK_BEFORE_TITLE,
} from "@/components/approvals/ask-first-copy";
import { ConnectRefusedNotice } from "@/components/connections/connect-refused-notice";
import {
  IconArrowUpRight,
  IconChevronRight,
  IconExternalLink,
  IconPuzzle,
  IconTool,
} from "@/components/icons";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  AddedServerAudienceRow,
  AddedServerDeleteRow,
} from "@/components/manage/added-server-rows";
import { AppToolRows } from "@/components/manage/app-tool-rows";
import { BotRows } from "@/components/manage/bot-switch-rows";
import { EveryBotOffDialog } from "@/components/manage/every-bot-off-dialog";
import { KeepAppToAdminsDialog } from "@/components/manage/keep-app-to-admins-dialog";
import { ORGANIZATION_SWITCH } from "@/components/manage/organization-app-switch";
import {
  PagedBots,
  reachWords,
  useRosterGlance,
} from "@/components/manage/paged-bots";
import { TurnAppOffDialog } from "@/components/manage/turn-app-off-dialog";
import { AccessRequestsSection } from "@/components/plugins/access-requests";
import { AccountModeDialog } from "@/components/plugins/account-mode-dialog";
import { asksFirst } from "@/components/plugins/bots-lose-access";
import {
  BrokeredAccountRow,
  NotConnected,
  useBrokeredAccount,
} from "@/components/plugins/brokered-account-row";
import { KeyVersionOffer } from "@/components/plugins/key-version";
import { SkippedToolsNotice } from "@/components/plugins/skipped-tools-notice";
import { AppTeamGrantsRow } from "@/components/team-grants/team-grants-row";
import { useTeamsNamed } from "@/components/teams/use-teams";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from "@/components/ui/item";
import { SearchInput } from "@/components/ui/search-input";
import { Separator } from "@/components/ui/separator";
import { statusWash } from "@/components/ui/status-tint";
import { Switch } from "@/components/ui/switch";
import { grantRoster } from "@/lib/agents/grant-roster";
import { useBotListScope } from "@/lib/agents/list-scope";
import { botLabels, labelWithOwner } from "@/lib/agents/owners";
import { type AgentProfile, botsByIdQueryOptions } from "@/lib/agents/queries";
import {
  type BulkGrantOutcome,
  type BulkGrantProgress,
  grantToBotsMutationOptions,
} from "@/lib/app-grants/mutations";
import {
  accountModePreview,
  addCuratedServerMutationOptions,
  refreshPluginServerMutationOptions,
  registerOAuthClientMutationOptions,
  removePluginServerMutationOptions,
  setEveryBotMutationOptions,
  setOwnerGrantsMutationOptions,
} from "@/lib/apps/mutations";
import {
  appSetupQueryOptions,
  appsQueryOptions,
  catalogueQueryOptions,
} from "@/lib/apps/queries";
import { vendorNameOf } from "@/lib/apps/vendor-name";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  BROKER_SIGN_IN_FAILED,
  useBrokerCameBackFailed,
} from "@/lib/connections/broker-return";
import { disconnectedHere } from "@/lib/connections/disconnected-here";
import { ALWAYS_ON_APP, failing } from "@/lib/connections/rows";
import { storeMcpToken } from "@/lib/credentials/mutations";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersAppsNarrowingPreview,
  useOffersAppsNarrowingPreviewAllChanges,
} from "@/lib/deployment/queries";
import {
  type Failure,
  failureOf,
  failureSaid,
  loadFailure,
} from "@/lib/load-failure";
import { atStart, useManagePaths } from "@/lib/manage-paths";
import { SEARCH_MAX } from "@/lib/people/queries";
import { useConsentTab } from "@/lib/plugins/consent-tab";
import { signsInForDirectory } from "@/lib/plugins/directory-state";
import {
  connectAccountMutationOptions,
  disconnectBrokeredMutationOptions,
} from "@/lib/plugins/mutations";
import {
  brokeredConnectionDescription,
  brokeredDisconnectNote,
  brokeredReach,
  directoryProvider,
  fromDirectory,
} from "@/lib/plugins/provider-vocabulary";
import {
  type CatalogueItem,
  connectionsQueryOptions,
  type PluginServer,
  personalConnections,
  sharedConnectionQueryOptions,
} from "@/lib/plugins/queries";
import {
  approvalTeamIds,
  botSharedAppsQueryOptions,
  describeApproval,
} from "@/lib/plugins/shared-use";
import {
  byToolMatch,
  toolInWords,
  toolMatches,
  toolName,
} from "@/lib/plugins/tool-words";
import {
  listsToolsOnceConnected,
  toolsListError,
} from "@/lib/plugins/tools-error";
import { useRedesignDrawn } from "@/lib/redesign-drawn";

/**
 * One vendor: what it needs from this deployment, and which Bots hold its tools.
 *
 * Its own page because what a connector needs configured differs by vendor and does not fit on a
 * row. A token for one, an OAuth client and a redirect URI for another, an instance hostname for a
 * third, and then a grant per tool per Bot. The screen this replaced tried to hold all of that in a
 * list and grew a column per Bot, which is how a grant goes unread.
 *
 * Drawn under Admin in the team edition and under Settings in the personal one: see `manage-paths`.
 */

/** Which of the four dialogs is open, or none. */
type OpenDialog = "token" | "client" | "instance" | "grant" | null;

/** The set with one member toggled, as a new set so React sees the change. */
function toggled(
  set: ReadonlySet<string>,
  member: string,
): ReadonlySet<string> {
  const next = new Set(set);
  if (!next.delete(member)) next.add(member);
  return next;
}

/**
 * The grant dialog's tickboxes for one half of an app's tools: each named in words, with what it
 * does in one sentence under it (`toolInWords`). They read as `GITHUB_ACTIONS_LIST_JOBS_FOR_…`, a
 * column of hundreds of stored names nobody could choose between.
 */
function GrantToolChecks({
  app,
  tools,
  selected,
  onToggle,
}: {
  app: string;
  tools: readonly { name: string; ref: string; description: string }[];
  selected: ReadonlySet<string>;
  onToggle: (ref: string) => void;
}) {
  return (
    <div className="space-y-2">
      {tools.map((tool) => {
        const { label, summary } = toolInWords(app, tool);
        const id = `grant-tool-${tool.ref}`;
        return (
          <div className="flex items-start gap-2" key={tool.ref}>
            <Checkbox
              aria-describedby={summary ? `${id}-summary` : undefined}
              checked={selected.has(tool.ref)}
              className="mt-0.5"
              id={id}
              onCheckedChange={() => onToggle(tool.ref)}
            />
            <div className="min-w-0">
              <label className="text-sm [overflow-wrap:anywhere]" htmlFor={id}>
                {label}
              </label>
              {summary ? (
                <p
                  className="text-muted-foreground text-xs"
                  id={`${id}-summary`}
                >
                  {summary}
                </p>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** The ticked Bots with one toggled, as a new map so React sees the change. */
function toggledBot(
  ticked: ReadonlyMap<string, AgentProfile>,
  bot: AgentProfile,
): ReadonlyMap<string, AgentProfile> {
  const next = new Map(ticked);
  if (!next.delete(bot.id)) next.set(bot.id, bot);
  return next;
}

/**
 * How much of this vendor one Bot holds, in the same voice as `reachWords`.
 *
 * The same decision counted the other way round, for the rows that open a Bot's own page against
 * this app. Named ends rather than a fraction, for the reason recorded above: "0/167" reads as a
 * score, and the two answers worth recognising without reading are none of it and all of it.
 */
function heldSummary(held: number, total: number): string {
  if (held === 0) return "No tools";
  if (held === total) return total === 1 ? "1 tool" : "Every tool";
  return `${held} of ${total} tools`;
}

/**
 * One Bot's standing with the shared account behind THIS app, read off its own exposure.
 *
 * Nothing when the Bot does not hold this app at all — `sharedAppsHeldBy` only lists apps a Bot has
 * at least one grant on, so there is no shared account for it to stand with yet — and nothing while
 * the fetch is still open, so no stale answer flashes ahead of the real one. "Not approved" matches
 * the word the shared-use inbox uses for the same absence (`shared-use-requests.tsx`), so an
 * administrator reads the same two words for the same fact wherever it comes up.
 */
function BotApprovalText({
  botId,
  serverId,
}: {
  botId: string;
  serverId: string;
}) {
  const exposure = useQuery(botSharedAppsQueryOptions(botId));
  const app = exposure.data?.apps.find((one) => one.serverId === serverId);
  /*
   * An approval that names a team is read by the team's name: each team it names read on its own,
   * and each read shared by every row that names the same team. Never the whole organization.
   */
  const teams = useTeamsNamed(approvalTeamIds(app?.approval));
  if (!app) return null;
  return (
    <span className="text-muted-foreground text-xs">
      {app.approval
        ? describeApproval(app.approval, teams.teams)
        : "Not approved"}
    </span>
  );
}

/**
 * An app's tools in the order a list of them on its page shows them: by the names it shows ("Get
 * IMAP settings" under G), not by the stored names they arrive sorted by, which put it under S as
 * `GMAIL_SETTINGS_GET_IMAP`.
 */
function listedTools<T extends { name: string }>(
  tools: readonly T[],
  app: string,
): readonly T[] {
  return tools
    .map((tool) => ({ tool, name: toolName(app, tool.name) }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ tool }) => tool);
}

/**
 * The host a token endpoint is on (`auth.example.com`), which names the app OpenBot is part of on
 * the row that says a server is reached through it. The server keeps the endpoint in the URL
 * parser's own spelling, so it parses; anything that doesn't is shown as it is.
 */
function endpointHost(endpoint: string | null | undefined): string {
  if (!endpoint) return "";
  try {
    return new URL(endpoint).host;
  } catch {
    return endpoint;
  }
}

/**
 * How this vendor is reached, from whichever record we have.
 *
 * Where the app came from (its `source`) is asked first because it is a fact this deployment
 * recorded when the app was added, not an inference: an app from the directory is reached through
 * the directory's service whatever the catalogue does or does not say about it.
 *
 * That order matters because the catalogue has nothing to say about a brokered app — it is not a
 * curated entry — and what stood here was `entry?.auth ?? "deployment-bearer"`: a guess, and the
 * one guess that is wrong for the one row shape that cannot hold a token. The page then offered
 * "one credential, used for everybody" to the connector whose whole point is that each person
 * connects their own account, and would have stored a token nothing ever reads.
 *
 * A server an administrator added by URL is still the fallback's case, and still correct there,
 * unless it was marked with an Entra scope. Then each call carries a token Microsoft Entra issues
 * for the person asking, so it is reached as that person and has no token to paste: the shared-token
 * shape would say the opposite of what it does.
 */
export function connectionKindFor(
  server: PluginServer | undefined,
  auth: CatalogueItem["auth"] | undefined,
): CatalogueItem["auth"] | "brokered" | "person-entra" | "person-host" {
  if (server && fromDirectory(server)) return "brokered";
  if (server?.entraScope) return "person-entra";
  // Reached as the person asking, on a token the app OpenBot is part of issues for them.
  if (server?.hostTokenEndpoint) return "person-host";
  // Added by its address, and it signs each person in: the same shape as a catalogue OAuth vendor.
  if (server?.signIn) return "user-oauth";
  return auth ?? "deployment-bearer";
}

/**
 * A row whose whole content is connection state, standing in for it when it could not be read.
 *
 * DRAWN BY BOTH ROWS THAT READ listConnections — the brokered account and the
 * `user-oauth` one — because the defaulting they suffer from is the same and so is the honest
 * answer to it. Neither is drawn on a deployment-token server, which has no connection state to
 * fail on.
 *
 * IN THE ROW'S OWN PLACE, so the card keeps its shape and the sentence sits where the thing it is
 * about would have been. What it must not say is anything about whether an account exists: the
 * whole defect is that a failed read defaulted to "not connected", and a second sentence guessing
 * in the other direction would be the same mistake with better manners.
 *
 * `role="alert"` rather than plain text, because this appears in place of a row that carried
 * buttons — somebody reading with a screen reader has to be told the controls are gone and why,
 * not left to notice their absence.
 */
function ConnectionStateUnreadable({ error }: { error: unknown }) {
  const paths = useManagePaths();
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>Your account</ItemTitle>
        <ItemDescription role="alert">
          {/* A hosted OpenBot's logs are OpenBot by CopilotKit's: its admin can't read them. */}
          {loadFailure(
            error,
            paths.hosted
              ? "Couldn't load whether you've connected an account here. Try again in a moment."
              : `Couldn't load whether you've connected an account here. Try again in a moment, or check ${paths.deploymentName}'s logs if it keeps happening.`,
          )}
        </ItemDescription>
      </ItemContent>
    </Item>
  );
}

export function PluginPage({
  pluginKey: key,
  startConnect = false,
  connectReady = false,
  startAdd,
  onAdded,
}: {
  pluginKey: string;
  /**
   * Start connecting on arrival: the key form for an app that takes a key (Browse apps just added
   * it), the sign-in for one that signs in (Reconnect on Connections, or on a card's shared account).
   * Only for a press made on the screen before, never for a link (lib/connections/connect-press.ts).
   */
  startConnect?: boolean;
  /** A link asked for the connect: its press is focused, and nothing starts until it is pressed. */
  connectReady?: boolean;
  /**
   * Open the form a catalogue entry needs before it can be added, on arrival: its instance host or
   * its access token. The list of apps to reconnect after a move opens it, so the admin's Reconnect
   * is one press.
   */
  startAdd?: "instance" | "token";
  /** Once the app is added here, where the page was opened to add it from somewhere else. */
  onAdded?: () => void;
}) {
  const paths = useManagePaths();
  // One person: adding and connecting are one step, and nothing here is about other people.
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const personal = capabilities?.edition === "personal";
  /*
   * The new design's "Offer {app}" switch, in Admin of the team edition: off opens the turn-off page
   * (admin/plugins/$key_.turn-off.tsx) rather than today's dialog.
   */
  const offerPage = useRedesignDrawn() && !personal;
  // Whether this person may add apps, for the offer of an app's key version below.
  const role = useQuery(currentUserQueryOptions()).data?.role;
  // Whose vault a secret saved here goes into: each organization has its own.
  const vaultOwner = personal ? "OpenBot" : "this organization";
  // Routines is on for every Bot in every edition and has no off switch. See personal-defaults.ts.
  const alwaysOn = key === ALWAYS_ON_APP;
  const queryClient = useQueryClient();
  const plugins = useQuery(appsQueryOptions());
  const catalogue = useQuery(catalogueQueryOptions());
  const setup = useQuery(appSetupQueryOptions());
  const provider = directoryProvider(setup.data);
  /*
   * The administrator's OWN connections, not the deployment's.
   *
   * On an admin screen that is a deliberate mixture, and it is the useful one: setting a per-person
   * connector up and finding out whether it works are two different questions, and the second has no
   * answer anywhere on this page without it. Nobody else's connection is readable here — the endpoint
   * only ever returns the caller's, so this cannot become a list of who has connected what.
   */
  const connections = useQuery(connectionsQueryOptions());
  /*
   * Under Admin, every Bot in the organization (lib/agents/list-scope.tsx), which can be tens of
   * thousands. The lists below read them a page at a time (`PagedBots`); the counts read the first
   * page, which in most organizations holds them all (`useRosterGlance`).
   */
  const scope = useBotListScope();
  const roster = useRosterGlance(scope);
  /*
   * The row itself rather than whether there is one, because the brokered row below wants what the
   * last re-check found and that is written on this same row. Asking a second time for it would be
   * a second answer to a question this read already carried.
   *
   * ONLY THIS PERSON'S OWN ROWS. A Shared app's deployment row arrives on the same read, and taking
   * it for "you connected" would tell an administrator their own account is live when the one live
   * account is the team's.
   */
  const connection = personalConnections(
    connections.data?.connections ?? [],
  ).find((row) => row.serverId === key);
  const youConnected = connection !== undefined;
  /*
   * A sign-in the vendor withdrew: the row stands over a revoked grant. It read as Connected with
   * nothing to press; it is offered Reconnect, which is Connect's press.
   */
  const withdrawn = connection?.revoked === true;
  /*
   * A CONNECTIONS READ THAT FAILED IS SAID RATHER THAN DEFAULTED, AND ONLY WHERE IT IS READ.
   *
   * Nothing read `connections.error` at all, so a 500 from listConnections degraded an
   * account whose last check did not come back clean to "not connected" — dropping the sentence and
   * withdrawing both Re-check and Disconnect — with no error text anywhere on the page.
   *
   * WITHHELD PER ROW RATHER THAN PER PAGE, which is the difference between this screen and the
   * personal one. There, the page's entire content IS connection state, so drawing nothing is the
   * honest whole answer. Here the page also carries the tools, the grants, Refresh and Remove, none
   * of which touch this read — and a deployment-token server has no connection state on it at all.
   * Collapsing the page on this error took an administrator's Remove button away at the exact
   * moment something was failing, for every plugin in the deployment rather than only the two kinds
   * that read this.
   *
   * BOTH KINDS THAT READ IT, not just the brokered one: the `user-oauth` "Your account" row derives
   * its whole sentence and its Connect button from {@link youConnected}, which is the same defaulted
   * `false` the brokered row was getting.
   */
  const connectionsUnreadable = connections.error !== null;

  // The error itself, not its words, so a hold is drawn calmly (lib/load-failure.tsx).
  const [error, setError] = useState<Failure | null>(null);
  // The switch's off, asked first (`TurnAppOffDialog`).
  const [turningOff, setTurningOff] = useState(false);
  // "Bot owners can give it to their Bots" turned off, asked first (`KeepAppToAdminsDialog`).
  const [keepingToAdmins, setKeepingToAdmins] = useState(false);
  // Asked while the capability is still on its way too: only a server that says no skips it.
  const keepToAdminsAsks = asksFirst(useOffersAppsNarrowingPreview());
  // Every Bot turned off, asked first (`EveryBotOffDialog`).
  const [turningEveryBotOff, setTurningEveryBotOff] = useState(false);
  const everyBotOffAsks = asksFirst(useOffersAppsNarrowingPreviewAllChanges());
  const [dialog, setDialog] = useState<OpenDialog>(startAdd ?? null);
  /** Which way the mode-switch confirmation is asking, or null while it is closed. */
  const [modeTarget, setModeTarget] = useState<"personal" | "shared" | null>(
    null,
  );
  const [token, setToken] = useState("");
  const [instanceHost, setInstanceHost] = useState("");
  const [client, setClient] = useState({ clientId: "", clientSecret: "" });
  /**
   * Who gets the tools, and which, while the grant dialog is open. The Bots themselves, not their
   * ids: the dialog lists a page at a time and searches, so a Bot ticked earlier may not be on the
   * list now, and the sentence above Grant still names it.
   */
  const [selectedBots, setSelectedBots] = useState<
    ReadonlyMap<string, AgentProfile>
  >(new Map());
  const [selectedRefs, setSelectedRefs] = useState<ReadonlySet<string>>(
    new Set(),
  );
  /** What the grant dialog's list of tools is narrowed to: an app can offer hundreds. */
  const [toolSearch, setToolSearch] = useState("");
  /**
   * How many of the chosen Bots a bulk grant has finished, or null when none is running.
   *
   * A count rather than a boolean because a bulk grant is one write per Bot, and a button that says
   * only "Granting…" for the length of them gives an admin no way to tell a slow batch from a stuck
   * one.
   */
  const [granting, setGranting] = useState<BulkGrantProgress | null>(null);
  /** The Bots the last bulk grant couldn't give the tools to, each with why. */
  const [grantFailures, setGrantFailures] = useState<
    BulkGrantOutcome["failed"]
  >([]);
  const grantToBots = useMutation(grantToBotsMutationOptions(queryClient));

  /* Every write reports into one banner rather than each growing its own handler. */
  const report = { onError: (thrown: Error) => setError(thrown) };
  const addCurated = useMutation({
    ...addCuratedServerMutationOptions(queryClient),
    ...report,
  });
  const registerClient = useMutation({
    ...registerOAuthClientMutationOptions(queryClient),
    ...report,
  });
  const refresh = useMutation({
    ...refreshPluginServerMutationOptions(queryClient),
    ...report,
  });
  const ownerGrants = useMutation({
    ...setOwnerGrantsMutationOptions(queryClient),
    ...report,
  });
  const everyBot = useMutation({
    ...setEveryBotMutationOptions(queryClient),
    ...report,
  });
  const navigate = useNavigate();
  const remove = useMutation({
    ...removePluginServerMutationOptions(queryClient),
    ...report,
    /*
     * BACK TO THE LIST FOR AN APP THIS PAGE CAN'T TURN BACK ON, the way Connections itself treats
     * one. A catalogue app is listed there on or off, and its page, off, offers Connect. An app
     * added from a broker's directory, or by its address, is listed only while it is on, and is
     * added from the directory, which says what adding it means first. With its row gone this page
     * had nothing left to draw and said "Connector unavailable" about the app just turned off.
     *
     * Asked of the catalogue as it stood when the switch was pressed. Awaited, because the
     * mutation runs its own `onSettled` refetch only after this returns: started any sooner, the
     * refetch landed before the navigation and the page drew "Connector unavailable" on its way out.
     */
    onSuccess: async (_data, serverId) => {
      const listed = queryClient
        .getQueryData(catalogueQueryOptions().queryKey)
        ?.some((item) => item.key === serverId);
      if (!listed) await navigate(paths.plugins());
    },
  });
  // Embedded in another app's page, the sign-in opens in a tab of its own (lib/plugins/consent-tab.ts).
  const consent = useConsentTab();
  const connectSelf = useMutation({
    // Back to this page afterwards, not to the personal settings screen.
    ...connectAccountMutationOptions("admin"),
    onError: (thrown: Error) => {
      consent.drop();
      setError(thrown);
    },
    /*
     * A full page navigation, not a fetch. The consent screen is the vendor's own and has to be
     * shown to this person in their own browser; there is deliberately nothing here that could
     * complete it for them, and nothing about being an administrator changes that.
     */
    onSuccess: (start) => {
      /*
       * A 200 with no url on it is not a url to follow. This press is on a `user-oauth` catalogue
       * entry, whose half of that route always mints one or refuses, so this is the server having
       * answered something this page does not understand. Assigning it navigated to a page called
       * `undefined` on this deployment's own origin. See `connectAccountMutationOptions`.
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
        setError({
          message:
            "Couldn't start connecting, so nothing was connected. Try again, or check this connector's setup if it keeps happening.",
        });
        return;
      }
      consent.go(authorizationUrl);
    },
  });
  /*
   * DISCONNECT, for an app OpenBot signs the person in to itself: the same write a directory app's
   * row makes (disconnectApp). The app is asked to end the access where it can be, then OpenBot
   * forgets the sign-in, and the row reads as not connected with Connect offered again. A refusal is
   * said in the banner, and the row stays Connected.
   *
   * The row offered nothing here, and the app's switch was the only control on the page: Fireflies
   * on OpenBot Desktop read "Connected" with no way to take the account back short of turning the
   * app off for every Bot.
   */
  const disconnectSelf = useMutation({
    ...disconnectBrokeredMutationOptions(queryClient),
    ...report,
  });
  const [disconnectingSelf, setDisconnectingSelf] = useState(false);
  const entry = catalogue.data?.find((item) => item.key === key);
  const server = plugins.data?.find((item) => item.id === key);
  /*
   * The Bots holding any of this app's grants, withdrawn ones included: anybody hidden from this
   * person's list who is one of them is still listed (`grantRoster`, `PagedBots`).
   */
  const holders = [
    ...(server?.tools ?? []).flatMap((tool) => tool.grantedTo),
    ...(server?.withdrawn ?? []).flatMap((held) => held.grantedTo),
  ];
  /*
   * Every Bot, where they all came on the first page: then a grant's count says "2 of 3 Bots" as it
   * always did. Past that the total isn't known without reading them all, and it says "2 Bots".
   */
  const botCount = roster.whole
    ? grantRoster({
        roster: roster.whole.shown,
        hidden: roster.whole.hidden,
        holders,
      }).length
    : null;
  /*
   * The Bots the mode-switch dialog's dry run names, read by id with their owners, hidden ones too.
   * The dry run can name a Bot that holds no grant on this app today (the default team rule a
   * Shared switch writes reaches `*`), so it is asked for the very Bots it names, never the whole
   * organization. The same read as the dialog's own, so it is one request.
   */
  const modePreview = useQuery({
    queryKey: ["account-mode", key, modeTarget ?? "shared"],
    queryFn: () => accountModePreview(key, modeTarget ?? "shared"),
    enabled: modeTarget !== null,
  });
  const namedInPreview = useQuery({
    ...botsByIdQueryOptions(
      (modePreview.data?.bots ?? []).map((bot) => bot.botId),
      scope,
    ),
    enabled: (modePreview.data?.bots.length ?? 0) > 0,
  });
  // A name more than one of them has says whose each is (`botLabels`).
  const botNames = Object.fromEntries(botLabels(namedInPreview.data ?? []));

  const auth = connectionKindFor(server, entry?.auth);
  /* Added by its address, and it answered with no account at all: nothing is missing here. */
  const openByUrl =
    server?.source === "address" &&
    !server.signIn &&
    !server.entraScope &&
    !server.hostTokenEndpoint &&
    !server.hasCredential;
  const title = entry?.title ?? server?.title ?? key;
  /*
   * WHO MAY MARK IT REACHED AS THE PERSON, through the app OpenBot is part of: an organization's
   * admin, on a server added by its address, where the deployment can (`hostTokenApps`), on its own
   * screen (`HostTokenPage`). Not on one marked with an Entra scope, which replaceApp refuses beside
   * it. One already marked can always be changed or stopped, even where the deployment no longer has
   * the key, since replaceApp still takes the mark away there.
   *
   * A SERVER WITH A KEY IS TOLD, NOT OFFERED. replaceApp keeps a key the server has when none is
   * sent and refuses hostToken beside it, so the way there is removing the server, which retires its
   * key, and adding it again with a token endpoint.
   */
  const mayMark =
    !personal &&
    isOrganizationAdmin(role) &&
    server?.source === "address" &&
    !server.entraScope;
  const hostTokenHere =
    mayMark &&
    capabilities?.hostTokenApps === true &&
    auth === "deployment-bearer";
  const offerHostToken = hostTokenHere && !server?.hasCredential;
  const keyBlocksHostToken = hostTokenHere && server?.hasCredential === true;
  const changeHostToken = mayMark && auth === "person-host";
  const hostTokenScreen = (
    <Link params={{ key }} to="/admin/plugins/$key/host-token" />
  );

  /* Bound once because the brokered row below is told it twice — once inside the whole
     disconnected sentence and once on its own — and two copies of it would drift. */
  /* It names this app's own account. It said "your documents" on every app, Gmail included,
     because it was written for Google Drive. */
  const reassurance = `Setup is complete without it, and it reaches only your own ${vendorNameOf(title)} account.`;

  /*
   * A SHARED APP'S ROW IS THE TEAM ACCOUNT, NOT THIS ADMINISTRATOR'S.
   *
   * The deployment row is listed whether or not anything is connected to it, so its presence is not
   * the answer — its `connected` field is. The hook below is still called once and unconditionally,
   * per the rules of hooks; what changes is which row feeds it.
   */
  const shared = server?.accountMode === "shared";
  // A Shared app's one account, read on its own: a person's connections never carry it.
  const sharedAccount = useQuery({
    ...sharedConnectionQueryOptions(key),
    enabled: shared,
  });
  const sharedConnection = shared ? sharedAccount.data : undefined;
  const accountRow = shared ? sharedConnection : connection;

  /*
   * Everything the brokered row below reads and does, shared with the personal connected-accounts
   * screen that draws the same row. See `brokered-account-row.tsx`.
   *
   * `connectSelf` and `disconnectSelf` above stay: they are the `user-oauth` row's Connect and
   * Disconnect, which is a different row with nothing brokered to confirm.
   */
  /* A broker's sign-in that came back failed: said above the row, with Connect again. */
  const brokerFailed = useBrokerCameBackFailed();
  const brokeredAccount = useBrokeredAccount({
    connectsWith: server?.connectsWith ?? null,
    // Off the declared capability, never off the vendor's name. See the row's own field.
    reconnectsInPlace: setup.data?.authorizesPerAction ?? false,
    brokered: auth === "brokered",
    configured: setup.data?.directoryAvailable ?? false,
    recorded: shared ? (sharedConnection?.connected ?? false) : youConnected,
    // Words the row says itself, or the error kept whole: either way drawn through the shared rule.
    report: (said: string | Failure | null) =>
      setError(typeof said === "string" ? { message: said } : said),
    // Back to this page afterwards, not to the personal settings screen.
    returnTo: "admin",
    serverId: key,
    shared,
    /*
     * Absent where this person has never connected the app, and false rather than asserted: with no
     * row there is nothing that could have been checked, which is exactly what the server's own
     * columns default to. The three are optional on the type because that endpoint concatenates two
     * reads and only a brokered row carries them.
     */
    verified: accountRow?.verified ?? false,
    verifiedAt: accountRow?.verifiedAt ?? null,
    /*
     * AND THIS ONE IS NOT FLATTENED, for the reason the personal screen gives: the two above fall
     * back on the server's own column defaults, while a null here is the server's record that the
     * last check spent nothing — not the absence of a record. The row draws a different sentence
     * for each, so the difference has to reach it.
     */
    probe: accountRow?.probe,
    /*
     * WHILE THIS ONE IS, for the reason that screen gives too: it is the Re-check button's gate and
     * not a sentence. The record above says what was spent and this says whether the app has
     * anything to spend today — asking the record the second question is what left a key nothing
     * was tried on with no way to ever have anything tried on it. Absent and false are the same
     * closed gate, so the fallback costs nothing here.
     */
    checkable: accountRow?.checkable ?? false,
  });
  /*
   * The app the brokered sentences name in the personal edition, where the one person reading is
   * spoken to as "you". Undefined in the team edition, whose sentences are about each person.
   */
  const brokeredApp = personal
    ? { title, kind: brokeredAccount.kind }
    : undefined;

  /** Adding is two writes when a token was typed: the credential, then the record pointing at it. */
  const add = async () => {
    setError(null);
    try {
      const credentialId =
        auth === "deployment-bearer"
          ? await storeMcpToken(key, token || undefined)
          : undefined;
      await addCurated.mutateAsync({
        key,
        instanceHost: instanceHost || undefined,
        credentialId,
      });
      if (auth === "user-oauth" && client.clientId && client.clientSecret) {
        await registerClient.mutateAsync({ serverId: key, ...client });
      }
      setToken("");
      setClient({ clientId: "", clientSecret: "" });
      setDialog(null);
      onAdded?.();
      return true;
    } catch (thrown) {
      setError(failureOf(thrown, "Couldn't add the app. Try again."));
      return false;
    }
  };

  /** Set when Connect opened the OAuth client form: saving it goes on to the sign-in. */
  const connectAfterClient = useRef(false);

  /*
   * ONE PRESS, IN EVERY EDITION. Connect adds the app (for everyone in the organization, in the team
   * edition) and goes straight on to what is left, the way a Bot's card and Browse apps do: the
   * sign-in for an app reached as you once there is a client to consent against, and otherwise the
   * form that has to be filled in first. An app that takes a token or an instance host opens that
   * form before anything is added, and its Save adds it. There used to be an "Enable for this
   * organization" switch here, and Connect only appeared after it: two steps for one thing.
   */
  const connectNew = async () => {
    setError(null);
    if (auth === "deployment-bearer") {
      setDialog("token");
      return;
    }
    if (entry?.perInstance) {
      setDialog("instance");
      return;
    }
    /*
     * Claimed on the click, for an app reached as you: adding it and reading the catalogue come
     * before the sign-in. Let go of where nothing opens one, a refusal or a failed read among them.
     */
    if (auth === "user-oauth") consent.claim();
    try {
      if (await add()) await signInOnceAdded();
      else consent.drop();
    } catch (thrown) {
      consent.drop();
      throw thrown;
    }
  };

  /** What is left once Connect has added it, for an app reached as you: the sign-in. */
  const signInOnceAdded = async () => {
    if (auth !== "user-oauth") {
      consent.drop();
      return;
    }
    const fresh = await queryClient.fetchQuery({
      ...appsQueryOptions(),
      staleTime: 0,
    });
    const added = fresh.find((item) => item.id === key);
    if (added && (added.hasCredential || added.dynamicClient)) {
      connectSelf.mutate(key);
      return;
    }
    // No client to consent against yet: its form, and the sign-in once it is saved.
    consent.drop();
    connectAfterClient.current = true;
    setDialog("client");
  };

  /*
   * One write per Bot, a few Bots at a time (`grantToBotsMutationOptions`). It was one write per
   * tool per Bot, one after another: "Select all" on an app of two hundred tools for six Bots was
   * twelve hundred requests in a row. Each Bot is given every chosen tool or none, and one Bot
   * refused never stops the others: the dialog stays open naming each Bot it couldn't give them to,
   * with the reason, and Try again asks only for those.
   */
  const grantSelected = async (agentIds: readonly string[]) => {
    setError(null);
    setGrantFailures([]);
    let outcome: BulkGrantOutcome;
    try {
      outcome = await grantToBots.mutateAsync({
        app: key,
        refs: [...selectedRefs],
        agentIds,
        onProgress: setGranting,
      });
    } catch (thrown) {
      setError(
        failureOf(thrown, "Couldn't give the tools to those Bots. Try again."),
      );
      return;
    } finally {
      setGranting(null);
    }
    if (outcome.failed.length === 0) {
      setDialog(null);
      return;
    }
    setGrantFailures(outcome.failed);
    // Only the Bots still to give them to stay chosen, so Try again asks for those alone.
    const refused = new Set(outcome.failed.map((failed) => failed.agentId));
    setSelectedBots(
      (previous) => new Map([...previous].filter(([id]) => refused.has(id))),
    );
  };

  /*
   * THE SIGN-IN ON ARRIVAL (`startConnect`), for an app OpenBot signs in to itself that is here,
   * with a client to consent against, and whose account isn't connected or was withdrawn: the same
   * press as the Connect or Reconnect below, made for the person who already pressed Reconnect on
   * Connections. Once per visit. A directory app's row starts its own (`BrokeredAccountRow`).
   */
  const signInOnArrival =
    startConnect &&
    auth === "user-oauth" &&
    server !== undefined &&
    (server.hasCredential || server.dynamicClient) &&
    connections.isSuccess &&
    (!youConnected || withdrawn);
  const signInStarted = useRef(false);
  const { mutate: startSignIn } = connectSelf;
  useEffect(() => {
    if (!signInOnArrival || signInStarted.current) return;
    signInStarted.current = true;
    startSignIn(key);
  }, [signInOnArrival, startSignIn, key]);

  /*
   * TRY AGAIN ON ARRIVAL, for a server added by its address with no account whose tools couldn't be
   * read: its tile's Try again (`startConnect`) asks it once more, as Refresh tools below does.
   */
  const retryOnArrival =
    startConnect &&
    server?.source === "address" &&
    !server.signIn &&
    failing(server);
  const retryStarted = useRef(false);
  const { mutate: retryNow } = refresh;
  useEffect(() => {
    if (!retryOnArrival || retryStarted.current) return;
    retryStarted.current = true;
    retryNow(key);
  }, [retryOnArrival, retryNow, key]);

  /*
   * Nothing rather than a placeholder, so no sentence asserts anything while the fetch is open —
   * AND BOTH READS ARE WAITED FOR. `recorded`, `verified`, `verifiedAt`, `probe` and `checkable`
   * all come off the connections read and this gated on `plugins` alone, so a connections read
   * still in flight drew the brokered row with the whole of its state defaulted to "you have never
   * connected this". The personal screen had the identical gap; see its own note.
   */
  if (plugins.isPending || catalogue.isPending || connections.isPending) {
    return <PageShell title="Connector">{null}</PageShell>;
  }
  /*
   * Gated on the plugin list having ARRIVED, the guard the per-Bot grant screen already keeps
   * (`plugins.data && !server`). `isPending` goes false on a failed fetch exactly as it does on a
   * successful one, so `!(entry || server)` alone cannot tell "this deployment has no plugin by
   * that name" apart from "the plugin list could not be read", and a request that never came back
   * is no evidence for the first. Nothing on this page survives the failure: the title, the tools
   * and the grants are all that one response.
   */
  if (!plugins.data || !catalogue.data) {
    return (
      <PageShell
        backButton={{ label: paths.pluginsLabel, linkProps: paths.plugins() }}
        title={paths.pluginsLabel}
      >
        <p className="mt-12 text-destructive text-sm" role="alert">
          {loadFailure(
            [plugins.error, catalogue.error],
            personal
              ? "Couldn't load your connectors. Try again in a moment."
              : "Couldn't load connectors. Try again in a moment.",
          )}
        </p>
      </PageShell>
    );
  }
  if (!(entry || server)) {
    return (
      <PageShell
        backButton={{ label: paths.pluginsLabel, linkProps: paths.plugins() }}
        description={
          personal
            ? "There is no connector with that name."
            : "There is no connector with that name, here or in the catalogue."
        }
        title="Connector unavailable"
      >
        <PageEmpty icon={IconPuzzle} title="Connector not found">
          Nothing to configure.
        </PageEmpty>
      </PageShell>
    );
  }

  const listed = server ? listedTools(server.tools, key) : [];
  /* The grant dialog's two halves of the tool list, split by what a boundary would see. */
  const reads = server?.tools.filter((tool) => tool.effect !== "write") ?? [];
  const writes = server?.tools.filter((tool) => tool.effect === "write") ?? [];
  const chosenWrites = writes.filter((tool) =>
    selectedRefs.has(tool.ref),
  ).length;
  /*
   * The dialog's rows: each half narrowed by its search, in the order the page lists them. What is
   * chosen is kept whatever the search shows, and the sentence over Grant counts all of it.
   */
  const shownTools = (tools: typeof reads) =>
    byToolMatch(
      key,
      listedTools(
        tools.filter((tool) => toolMatches(key, tool, toolSearch.trim())),
        key,
      ),
      toolSearch,
    );
  const shownReads = shownTools(reads);
  const shownWrites = shownTools(writes);
  /*
   * Under Admin any person's copy of a Bot could be the one ticked, so each says whose it is
   * (`labelWithOwner`). A person's own list names their Bots alone, as it always did.
   */
  const nameOfChosen = (bot: AgentProfile) =>
    scope === "organization" ? labelWithOwner(bot) : bot.name;
  const chosenNames = [...selectedBots.values()].map(nameOfChosen);
  const chosenName = (agentId: string) => {
    const bot = selectedBots.get(agentId);
    return bot ? nameOfChosen(bot) : agentId;
  };

  return (
    <PageShell
      backButton={{ label: paths.pluginsLabel, linkProps: paths.plugins() }}
      description={entry?.summary ?? server?.summary}
      title={title}
    >
      {/* A refused disconnect is said in the dialog that asked, while it is open. */}
      {error && !disconnectingSelf ? (
        <p className="break-words text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}

      {brokerFailed &&
      auth === "brokered" &&
      !brokeredAccount.connected &&
      brokeredAccount.kind !== "fields" ? (
        <ConnectRefusedNotice
          appKey={key}
          className="mb-6"
          onConnect={brokeredAccount.connect}
          pending={brokeredAccount.connecting}
          text={BROKER_SIGN_IN_FAILED}
        />
      ) : null}

      {/*
       * No section heading. This is one decision, and a heading over a single row that repeats the
       * row's own title tells a reader nothing they cannot already see.
       */}
      <PageSection>
        <PageRows className="mt-0">
          {/*
           * Binary and immediate, which is what the layout skill reserves a Switch for: it takes
           * effect when switched and there is no save. It replaces an "Add to deployment" button and
           * a destructive "Remove" row that were the same decision drawn twice, in two places, one of
           * them looking far more dangerous than the other.
           *
           * The description states the consequence in the present tense, in both directions, because
           * switching this off deletes every grant on the vendor's tools and that is not recoverable
           * by switching it back on.
           */}
          {alwaysOn ? (
            <Item size="sm">
              <ItemContent>
                <ItemTitle>Always on</ItemTitle>
                <ItemDescription>
                  Every Bot can use it to schedule its own work.
                </ItemDescription>
              </ItemContent>
            </Item>
          ) : !server ? (
            /*
             * Not added yet: Connect, which adds it and goes on to whatever is left in the same
             * press (`connectNew`). The off switch below is drawn only once it is added.
             */
            <Item size="sm">
              <ItemContent>
                <ItemTitle>Connect {title}</ItemTitle>
                <ItemDescription>
                  {personal
                    ? "Connect it to give your Bots its tools. Bots can read with it right away, and ask you before they change anything."
                    : "Connect it to make it available to everyone in the organization. Then choose which Bots get its tools."}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  aria-label={`Connect ${title}`}
                  disabled={addCurated.isPending || connectSelf.isPending}
                  onClick={() => void connectNew()}
                  size="sm"
                  type="button"
                >
                  {addCurated.isPending ? "Connecting…" : "Connect"}
                </Button>
              </ItemActions>
            </Item>
          ) : server.source === "address" ? (
            /*
             * A SERVER ADDED BY ITS ADDRESS HAS NO SWITCH. Off deleted it, nothing of it is kept to
             * switch back on, and the switch read as a choice of who it was for. It has who it is
             * for here, and Delete at the end of the list (`AddedServerRows`).
             */
            personal ? null : (
              <AddedServerAudienceRow server={server} />
            )
          ) : (
            <Item size="sm">
              <ItemContent>
                <ItemTitle>
                  {personal
                    ? "On"
                    : offerPage
                      ? `Offer ${title}`
                      : ORGANIZATION_SWITCH.title}
                </ItemTitle>
                <ItemDescription>
                  {personal
                    ? "Your Bots can use its tools. Turning this off removes it and every Bot's access to its tools."
                    : offerPage
                      ? "Each person connects their own account."
                      : ORGANIZATION_SWITCH.on}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-label={
                    personal
                      ? `${title} on for your Bots`
                      : offerPage
                        ? `Offer ${title}`
                        : ORGANIZATION_SWITCH.label(title)
                  }
                  checked={server !== undefined && !remove.isPending}
                  onCheckedChange={(next) => {
                    setError(null);
                    if (next) void add();
                    /*
                     * Off asks first: on again doesn't bring back the connections and tools it ends.
                     * The new design asks on a page of its own, today's in a dialog.
                     */ else if (offerPage)
                      void navigate({
                        to: "/admin/plugins/$key/turn-off",
                        params: { key },
                      });
                    else setTurningOff(true);
                  }}
                />
              </ItemActions>
              <TurnAppOffDialog
                onCancel={() => setTurningOff(false)}
                onTurnOff={() =>
                  remove.mutate(key, { onSettled: () => setTurningOff(false) })
                }
                open={turningOff}
                pending={remove.isPending}
                personal={personal}
                title={title}
              />
            </Item>
          )}

          {/*
           * ONLY A BROKERED APP THAT HAS AN ACCOUNT TO MAKE. `NO_AUTH` is the Composio scheme with
           * nothing to connect at all — see `brokeredAccountsListedOn` — so there is no personal/
           * shared choice to offer for it, and a row here could only open a dialog that refuses.
           */}
          {/* The personal edition has one person, so whose account it is has one answer: yours. */}
          {!personal &&
          server &&
          fromDirectory(server) &&
          server.connectsWith !== "nothing" ? (
            <>
              <Separator />
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>Whose account</ItemTitle>
                  <ItemDescription>
                    {server.accountMode === "shared"
                      ? server.sharedOnly
                        ? `One shared account for everyone in this organization. It signs in with ${paths.deploymentName}'s own client, so it can't be made personal.`
                        : "One shared account for everyone in this organization."
                      : server.sharedOnly
                        ? `It signs in with ${paths.deploymentName}'s own client, so only a shared account can connect it.`
                        : "Each person connects their own."}
                  </ItemDescription>
                </ItemContent>
                {/*
                 * NO WAY BACK TO PERSONAL FOR AN APP THAT CAN ONLY HOLD A SHARED ACCOUNT, read off
                 * the listing's `sharedOnly` and never off the app's name. Personal would leave it
                 * with nobody able to connect it: the server refuses a person's account there.
                 */}
                {server.sharedOnly && server.accountMode === "shared" ? null : (
                  <ItemActions>
                    <Button
                      onClick={() =>
                        setModeTarget(
                          server.accountMode === "shared"
                            ? "personal"
                            : "shared",
                        )
                      }
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {server.accountMode === "shared"
                        ? "Make personal"
                        : "Make shared"}
                    </Button>
                  </ItemActions>
                )}
              </Item>
            </>
          ) : null}

          {/*
           * Who may give the app to a Bot. Binary and immediate, so a Switch. Every person's own
           * account and the built-in Routines start on; a deployment token, a shared account and an
           * app with no account start off, because a Bot given one of those reaches an account that
           * is not the asker's. An owner's grant runs on the asker's own account, except on a shared
           * account, where the grant lets the people who can use the Bot use the team account.
           * Not in the personal edition, where the owner of every Bot is the one person.
           */}
          {server && !personal && !alwaysOn ? (
            <>
              <Separator />
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>Bot owners can give it to their Bots</ItemTitle>
                  <ItemDescription>
                    {server.ownerGrants !== "any"
                      ? "Only an admin can give it to a Bot."
                      : shared
                        ? "Bot owners who give it to their Bots let those Bots use the shared account."
                        : "People can let Bots they own use it, on the account of whoever is asking."}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Switch
                    aria-label={`Let Bot owners give ${title} to their Bots`}
                    checked={server.ownerGrants === "any"}
                    disabled={ownerGrants.isPending}
                    onCheckedChange={(next) => {
                      setError(null);
                      // Off asks first where the server says who loses it (`KeepAppToAdminsDialog`).
                      if (!next && keepToAdminsAsks) {
                        setKeepingToAdmins(true);
                        return;
                      }
                      ownerGrants.mutate({
                        serverId: key,
                        ownerGrants: next ? "any" : "admin",
                      });
                    }}
                  />
                </ItemActions>
                {keepingToAdmins ? (
                  <KeepAppToAdminsDialog
                    appId={key}
                    onCancel={() => setKeepingToAdmins(false)}
                    onConfirm={() => {
                      setKeepingToAdmins(false);
                      ownerGrants.mutate({
                        serverId: key,
                        ownerGrants: "admin",
                      });
                    }}
                    title={title}
                  />
                ) : null}
              </Item>
              {/*
               * Every Bot in the organization, Bots made later too. Binary, so a Switch. Turning it
               * off takes back only what this switch gave, and asks first where the server says
               * how many Bots lose it.
               */}
              <Separator />
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>Every Bot</ItemTitle>
                  <ItemDescription>
                    {server.everyBot === true
                      ? "Every Bot in this organization can use it, Bots made later too."
                      : "Only the Bots it's given to can use it."}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Switch
                    aria-label={`Give ${title} to every Bot`}
                    checked={server.everyBot === true}
                    disabled={everyBot.isPending}
                    onCheckedChange={(next) => {
                      setError(null);
                      // Off asks first where the server says who loses it (`EveryBotOffDialog`).
                      if (!next && everyBotOffAsks) {
                        setTurningEveryBotOff(true);
                        return;
                      }
                      everyBot.mutate({ serverId: key, everyBot: next });
                    }}
                  />
                </ItemActions>
                {turningEveryBotOff ? (
                  <EveryBotOffDialog
                    appId={key}
                    onCancel={() => setTurningEveryBotOff(false)}
                    onConfirm={() => {
                      setTurningEveryBotOff(false);
                      everyBot.mutate({ serverId: key, everyBot: false });
                    }}
                    title={title}
                  />
                ) : null}
              </Item>
              {/*
               * Which teams may give it to their own Bots without asking. A set of teams, so a
               * summary and a dialog.
               */}
              <AppTeamGrantsRow appId={key} separator="before" title={title} />
            </>
          ) : null}
          {/* Last, under everything else about it; the only row in the personal edition. */}
          {server?.source === "address" ? (
            <AddedServerDeleteRow
              onDeleted={() => navigate(paths.plugins())}
              separator={personal ? undefined : "before"}
              server={server}
            />
          ) : null}
        </PageRows>
      </PageSection>

      {/*
       * People asking for this app: to switch it on, give it to a Bot, or connect its shared
       * account. Only when somebody is; the section draws nothing otherwise. Requests name who
       * asked — connections still name nobody.
       */}
      <AccessRequestsSection app={key} />

      <AccountModeDialog
        names={botNames}
        onOpenChange={(open) => !open && setModeTarget(null)}
        open={modeTarget !== null}
        serverId={key}
        target={modeTarget ?? "shared"}
        title={title}
      />

      {server ? (
        <PageSection
          description={
            /* The personal edition has one person, so each sentence speaks to them and names nobody else. */
            auth === "user-oauth"
              ? personal
                ? `Connect your ${vendorNameOf(title)} account through OpenBot. OpenBot registers an OAuth client, and your Bots see only what you can see.`
                : `This vendor answers as whoever is asking. ${paths.hosted ? "OpenBot" : "The deployment"} registers an OAuth client, and each person connects their own account. A Bot only sees what that person can see.`
              : auth === "builtin"
                ? `Built into ${paths.deploymentName}. There is no vendor to reach and no credential to keep. ${personal ? "A call runs as you." : "A call runs as whoever asked."}`
                : auth === "brokered"
                  ? /* The row below says how, at length. This says whose account it is, which is the part that decides what an admin has to do here — which is nothing. */
                    brokeredConnectionDescription(provider, brokeredApp)
                  : auth === "person-entra"
                    ? "This server answers as whoever is asking. Each call carries a token Microsoft Entra issues for that person, so a Bot only sees what they can see."
                    : auth === "person-host"
                      ? "This server answers as whoever is asking. Each call carries that person's token from the app OpenBot is part of. A Bot only sees what they can see."
                      : openByUrl
                        ? `${title} answers without an account, so ${personal ? "your Bots use" : "Bots use"} it as it is. Add a key only if ${title} gives you one.`
                        : personal
                          ? `What OpenBot sends to ${title}. Your Bots all use it.`
                          : "What OpenBot sends to the vendor. One credential for everybody in this organization."
          }
          title="Connection"
        >
          {/*
           * Rows that DO something, and nothing else — with two admitted exceptions. The layout
           * skill's third row kind — a value with no chevron and nothing to click — earns its
           * place on a screen full of them, but among four actionable rows a dead one reads as a
           * control that has stopped working. The redirect URI is prose under the card instead.
           *
           * The first exception is the OAuth client row for a vendor with a dynamic client: there
           * is a real fact to state — this deployment registers itself, nobody configures it —
           * right where the actionable client row would otherwise sit. Leaving that slot empty
           * would read as a missing setup step, not as nothing to do.
           *
           * The second is the whole Connection card for a builtin server: there is nothing to
           * configure, but a card of nothing under a "Connection" heading reads as a missing setup
           * step rather than as the answer. The row states that plainly instead of leaving the
           * card empty — and being first, it also gives the docsUrl row below something other than
           * the card's own top border to sit its leading separator against.
           *
           * The third is the brokered row, for the same reason as the second and one more: an
           * administrator looking at a Connection card with only somebody's personal account on it
           * will reasonably look for the deployment's half of the arrangement. There is one, it is
           * just not theirs to type, and saying so is the only way this card is not read as
           * half-configured.
           */}
          <PageRows>
            {auth === "builtin" ? (
              /*
               * Nothing to click. A builtin server runs inside this deployment, on tables it
               * already owns — there is no vendor to authenticate to and no credential to store.
               */
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>Connection</ItemTitle>
                  <ItemDescription>
                    Nothing to set up. These tools run inside{" "}
                    {paths.deploymentName}, on its own data.
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-xs">
                    Built in
                  </span>
                </ItemActions>
              </Item>
            ) : null}

            {auth === "brokered" ? (
              /*
               * Nothing to click. The deployment's half of a brokered app is one key held once,
               * for Composio rather than for this vendor, and it is set where every brokered app
               * reads it from — not here, per app, by hand.
               */
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>How this is reached</ItemTitle>
                  <ItemDescription>
                    {
                      brokeredReach(
                        provider,
                        brokeredApp,
                        brokeredAccount.kind === "fields",
                        paths.hosted,
                      ).description
                    }
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-xs">
                    {brokeredReach(provider, brokeredApp).badge}
                  </span>
                </ItemActions>
              </Item>
            ) : null}

            {auth === "person-entra" ? (
              /*
               * Nothing to click. The scope is set when the server is added by URL, and each call
               * exchanges the asking person's own Microsoft sign-in for a token to it. Shown so an
               * admin can see the mark at all: without this row the page drew the shared-token
               * shape over a server that never sends one.
               */
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>How this is reached</ItemTitle>
                  <ItemDescription>
                    As the person asking, through their Microsoft sign-in. There
                    is no token to paste.
                  </ItemDescription>
                  <code className="mt-1 block break-all font-mono text-muted-foreground text-xs">
                    {server?.entraScope}
                  </code>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-xs">
                    Microsoft Entra
                  </span>
                </ItemActions>
              </Item>
            ) : null}

            {auth === "person-host" ? (
              /*
               * Each call swaps a signed statement about the asking person for a token at the token
               * endpoint. An admin changes the endpoint or stops it on its screen (`HostTokenPage`).
               */
              <Item
                {...(changeHostToken ? { render: hostTokenScreen } : {})}
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>How this is reached</ItemTitle>
                  <ItemDescription>
                    As the person asking, through the app OpenBot is part of.
                    There is no token to paste.
                  </ItemDescription>
                  <code className="mt-1 block break-all font-mono text-muted-foreground text-xs">
                    {server?.hostTokenEndpoint}
                  </code>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-xs">
                    {endpointHost(server?.hostTokenEndpoint)}
                  </span>
                  {changeHostToken ? (
                    <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  ) : null}
                </ItemActions>
              </Item>
            ) : null}

            {auth === "deployment-bearer" ? (
              <Item
                render={
                  <button onClick={() => setDialog("token")} type="button" />
                }
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>Access token</ItemTitle>
                  <ItemDescription>
                    {openByUrl
                      ? "Nothing is sent. Add one if the server gives you a key."
                      : "Sent with every call to this vendor."}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-xs">
                    {server?.hasCredential
                      ? "Saved"
                      : openByUrl
                        ? "None needed"
                        : "Not set"}
                  </span>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
            ) : null}

            {offerHostToken ? (
              /*
               * The other way to reach a server added by its address, where OpenBot is part of
               * another app that signs people in: as each person, on a token that app issues.
               */
              <Item render={hostTokenScreen} size="sm">
                <ItemContent>
                  <ItemTitle>Reach as the person asking</ItemTitle>
                  <ItemDescription>
                    Use a token the app OpenBot is part of issues for each
                    person, instead of one for everybody.
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-xs">Off</span>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
            ) : null}

            {keyBlocksHostToken ? (
              /* Read-only: the server refuses it beside a key, and says how to get there. */
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>Reach as the person asking</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    Not while it has an access token. Remove it, which retires
                    the token, and add it again with a token endpoint.
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-xs">Off</span>
                </ItemActions>
              </Item>
            ) : null}

            {auth === "user-oauth" && server?.dynamicClient ? (
              /*
               * Nothing to click. This deployment registers its own OAuth client with the
               * vendor (RFC 7591) the first time anybody connects, so there is no client id
               * or secret for an administrator to hold, let alone paste.
               */
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>OAuth client</ItemTitle>
                  <ItemDescription>
                    {atStart(paths.deploymentName)} registers itself with the
                    vendor on first connect. There is nothing to paste.
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-xs">
                    Self-registered
                  </span>
                </ItemActions>
              </Item>
            ) : null}

            {auth === "user-oauth" && !server?.dynamicClient ? (
              <Item
                render={
                  <button onClick={() => setDialog("client")} type="button" />
                }
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>OAuth client</ItemTitle>
                  <ItemDescription>
                    Identifies {paths.deploymentName} to the vendor. On its own,
                    it can't reach anyone's documents.
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-xs">
                    {server?.hasCredential ? "Registered" : "Not registered"}
                  </span>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
            ) : null}

            {/*
             * The administrator's own account, on the setup screen.
             *
             * Setting a connector up and knowing whether it works are different questions, and the
             * second used to have no answer here: an administrator finished configuring Drive and
             * had to go to their personal settings to find out whether any of it was right. This row
             * answers it in place, and stays honest about being personal — it is this person's
             * connection, not deployment state, and it reaches their documents and nobody else's.
             *
             * It is NOT part of setup. The connector is fully configured without it, which is why it
             * sits below the client and says so rather than reading as the next required step.
             *
             * Shown once a client exists, because there is nothing to consent against before
             * that: a Connect button with no OAuth client behind it can only fail. A vendor with a
             * dynamic client is the exception — there is no client to register in advance, so
             * Connect is shown right away and is itself what creates one.
             *
             * A brokered app is shown right away too, and for the same reason: there is nothing
             * for an administrator to configure first, so there is no state in which connecting
             * could only fail. It is the one row on this card that is not optional in practice —
             * a brokered app reaches nobody until somebody connects — but it is still personal,
             * and still this person's account and nobody else's.
             *
             * The two are drawn by different things, which is the honest arrangement rather than
             * one row branching on `auth` in five places. Both are ended from here as well as begun,
             * with the same Disconnect under the row: connect, disconnect and reconnect work the
             * same way whichever way an app is connected.
             */}
            {auth === "brokered" ? (
              <>
                <Separator />
                {connectionsUnreadable ? (
                  <ConnectionStateUnreadable error={connections.error} />
                ) : server?.sharedOnly && !shared ? (
                  /*
                   * NO PERSONAL CONNECT FOR AN APP THAT CAN ONLY HOLD A SHARED ACCOUNT. It signs in
                   * with this deployment's own client, so this administrator's "own" account would
                   * be the organization's access under their name; the server refuses it. What is
                   * left to do is the switch above, after which the team account row is drawn here.
                   */
                  <Item size="sm">
                    <ItemContent>
                      <ItemTitle>Shared account</ItemTitle>
                      <ItemDescription>
                        {`${title} connects only as one shared account. Make it shared above, then connect that account here and give it to Bots.`}
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                ) : shared ? (
                  <BrokeredAccountRow
                    account={brokeredAccount}
                    edition={paths.edition}
                    connectedDescription={`Connected${sharedConnection?.displayName ? ` as ${sharedConnection.displayName}` : ""}${sharedConnection?.connectedBy ? ` by ${sharedConnection.connectedBy}` : ""}. Every Bot with these tools acts as this account.`}
                    disconnectedDescription="No shared account is connected. Bots with these tools are refused."
                    heading="Shared account"
                    notice="Sign in as the shared account, not your own."
                    provider={provider}
                    connectReady={connectReady}
                    startConnect={startConnect}
                    title={title}
                  />
                ) : (
                  <BrokeredAccountRow
                    account={brokeredAccount}
                    edition={paths.edition}
                    /* Said beside the button rather than after it: disconnecting ends the account
                       at Composio, so what it undoes is not the row here but the grant on this
                       person's mailbox, and connecting again is a fresh consent. Every Bot has
                       every tool in the personal edition, as the OAuth row below says. */
                    connectedDescription={
                      personal
                        ? `Connected. Your Bots use your ${vendorNameOf(title)} as you. ${brokeredDisconnectNote(provider)}`
                        : `Connected. A Bot with these tools uses your ${vendorNameOf(title)} as you. ${brokeredDisconnectNote(provider)}`
                    }
                    /* One person: connecting is what lets their Bots use it, as the OAuth row
                       below says, and there is no setup it could be beside. */
                    disconnectedDescription={
                      personal
                        ? `Connect your ${vendorNameOf(title)} account so your Bots can use it.`
                        : `Connect your own account to try this connector. ${reassurance}`
                    }
                    /* The half of the line above that is true whichever way this app connects.
                       An app whose key somebody types gets a different first sentence from the
                       row — pressing Connect opens a form rather than leaving for a consent
                       screen — and an administrator still has to be told they are not the step
                       that finishes the connector. */
                    disconnectedReassurance={personal ? undefined : reassurance}
                    provider={provider}
                    connectReady={connectReady}
                    startConnect={startConnect}
                    title={title}
                  />
                )}
              </>
            ) : null}

            {auth === "user-oauth" &&
            (server?.hasCredential || server?.dynamicClient) ? (
              <>
                <Separator />
                {connectionsUnreadable ? (
                  <ConnectionStateUnreadable error={connections.error} />
                ) : (
                  <Item size="sm">
                    <ItemContent>
                      <ItemTitle>Your account</ItemTitle>
                      {/* Never clamped, as a directory app's row isn't: after a disconnect the app
                          couldn't carry out, it names the one step left, and that is the part a
                          clamp would cut. */}
                      <ItemDescription className="line-clamp-none">
                        {withdrawn
                          ? `Your ${title} account needs reconnecting.`
                          : !youConnected &&
                              disconnectSelf.data?.revocationRequested === false
                            ? disconnectedHere(title, entry?.vendor ?? title)
                            : personal
                              ? youConnected
                                ? `Connected. Your Bots use your ${vendorNameOf(title)} as you.`
                                : `Connect your ${vendorNameOf(title)} account so your Bots can use it.`
                              : youConnected
                                ? `Connected. A Bot with these tools uses your ${vendorNameOf(title)} as you. Everybody else connects their own.`
                                : `Connect your own account to try this connector. ${reassurance}`}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      {withdrawn ? (
                        /* Connect's press over the withdrawn grant: the vendor's consent page. */
                        <Button
                          autoFocus={connectReady}
                          disabled={connectSelf.isPending}
                          onClick={() => {
                            setError(null);
                            consent.claim();
                            connectSelf.mutate(key);
                          }}
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          {connectSelf.isPending ? "Connecting…" : "Reconnect"}
                          <IconArrowUpRight />
                        </Button>
                      ) : youConnected ? (
                        <>
                          {/* Decorative: the word beside it already says which. */}
                          <span
                            aria-hidden="true"
                            className="size-1.5 rounded-full bg-success"
                          />
                          <span className="text-muted-foreground text-xs">
                            Connected
                          </span>
                        </>
                      ) : (
                        <>
                          <NotConnected />
                          {/* The arrow says this leaves OpenBot for the vendor's consent page. It does. */}
                          <Button
                            autoFocus={connectReady}
                            disabled={connectSelf.isPending}
                            onClick={() => {
                              setError(null);
                              consent.claim();
                              connectSelf.mutate(key);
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
                    {/*
                     * DISCONNECT, ON A LINE OF ITS OWN UNDER THE SENTENCE, exactly where a directory
                     * app's row puts it (`BrokeredAccountRow`). Offered over a withdrawn grant too:
                     * Reconnect is one way out of that state, and ending the account is the other.
                     */}
                    {youConnected ? (
                      <ItemFooter className="flex-wrap justify-start">
                        <Button
                          disabled={disconnectSelf.isPending}
                          onClick={() => {
                            setError(null);
                            disconnectSelf.reset();
                            setDisconnectingSelf(true);
                          }}
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          Disconnect
                        </Button>
                      </ItemFooter>
                    ) : null}
                    <ConfirmDialog
                      action="Disconnect"
                      error={disconnectSelf.error}
                      onConfirm={() =>
                        disconnectSelf.mutate(key, {
                          onSuccess: () => setDisconnectingSelf(false),
                        })
                      }
                      onOpenChange={setDisconnectingSelf}
                      open={disconnectingSelf}
                      pending={disconnectSelf.isPending}
                      pendingAction="Disconnecting…"
                      title={`Disconnect your ${vendorNameOf(title)} account?`}
                    >
                      <p>
                        {personal
                          ? `Your Bots can't use your ${vendorNameOf(title)} as you anymore.`
                          : `Bots can't use your ${vendorNameOf(title)} as you anymore.`}{" "}
                        You can connect it again.
                      </p>
                    </ConfirmDialog>
                  </Item>
                )}
              </>
            ) : null}

            {entry?.perInstance ? (
              <>
                <Separator />
                <Item
                  render={
                    <button
                      onClick={() => setDialog("instance")}
                      type="button"
                    />
                  }
                  size="sm"
                >
                  <ItemContent>
                    <ItemTitle>Instance host</ItemTitle>
                    <ItemDescription>
                      This vendor gives every customer their own hostname. It is
                      checked against the vendor's pattern before it is saved.
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <span className="text-muted-foreground text-xs">
                      {server?.address ?? "Not set"}
                    </span>
                    <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </ItemActions>
                </Item>
              </>
            ) : null}

            {entry?.docsUrl ? (
              <>
                <Separator />
                <Item
                  render={
                    <a href={entry.docsUrl} rel="noreferrer" target="_blank" />
                  }
                  size="sm"
                >
                  <ItemContent>
                    <ItemTitle>
                      {auth === "builtin"
                        ? "Documentation"
                        : "Vendor documentation"}
                    </ItemTitle>
                    <ItemDescription>
                      {auth === "builtin"
                        ? "What these tools offer, from the people who maintain them."
                        : "What this server offers, from the people who maintain it."}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <IconExternalLink className="size-4 shrink-0 text-muted-foreground" />
                  </ItemActions>
                </Item>
              </>
            ) : null}

            {/*
             * A server added by its address has no catalogue entry to say where it is, so the
             * address itself is shown. Read-only: a server at a different address is another server.
             */}
            {server?.source === "address" ? (
              <>
                <Separator />
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>Server address</ItemTitle>
                    <ItemDescription className="line-clamp-none break-all font-mono text-xs">
                      {server.address}
                    </ItemDescription>
                  </ItemContent>
                </Item>
              </>
            ) : null}
          </PageRows>

          {auth === "user-oauth" ? (
            <div className="mt-3 p-3">
              {server?.dynamicClient ? (
                <p className="text-muted-foreground text-sm">
                  {personal || paths.hosted ? "OpenBot" : "The deployment"}{" "}
                  registers its redirect URI itself. There is nothing to add at
                  the vendor.
                </p>
              ) : (
                <p className="text-muted-foreground text-sm">
                  Add this to the client's authorised redirect URIs at the
                  vendor, exactly as written. One wrong character fails there,
                  with an error that doesn't mention OpenBot.
                </p>
              )}
              {!setup.data?.redirectUri ? (
                <p className="mt-3 text-destructive text-sm" role="alert">
                  {/* A hosted OpenBot's address is OpenBot by CopilotKit's to set, not its admin's. */}
                  {paths.hosted
                    ? "OpenBot has no public address right now, so nobody can finish connecting. Try again later."
                    : `${atStart(paths.deploymentName)} has no public URL, so ${personal ? "you can't" : "nobody can"} finish connecting. Set OPENBOT_PUBLIC_URL.`}
                </p>
              ) : server?.dynamicClient ? null : (
                /* Selectable and monospaced: it is copied by hand into somebody else's console. */
                <code className="mt-3 block select-all break-all rounded bg-muted px-2 py-1 font-mono text-xs">
                  {setup.data.redirectUri}
                </code>
              )}
            </div>
          ) : null}

          {/*
           * THE SAME APP WITH ITS KEY, for an app the directory lists as a sign-in in place of its
           * key: the vendor's own server, or the directory's sign-in app. A quiet second way to
           * connect it, for somebody who may add apps, in one press: added, then its key form.
           */}
          {server &&
          signsInForDirectory(server) &&
          (personal || isOrganizationAdmin(role)) ? (
            <KeyVersionOffer appId={key} title={server.title} />
          ) : null}
        </PageSection>
      ) : null}

      {server ? (
        <PageSection
          /*
           * Beside the heading rather than on the page's own baseline. Refreshing is about this list
           * and nothing else on the screen — it asks the vendor what it offers now — so it belongs
           * where the list is named. Ghost, because it is a maintenance action rather than the thing
           * an administrator came here to do.
           */
          action={
            <div className="flex gap-1.5">
              <Button
                // A link asking to try a server that couldn't be reached again: this is the press.
                autoFocus={
                  connectReady &&
                  server.source === "address" &&
                  !server.signIn &&
                  failing(server)
                }
                onClick={() => refresh.mutate(key)}
                size="sm"
                type="button"
                variant="ghost"
              >
                Refresh tools
              </Button>
              {/*
               * Outline where refresh is ghost: granting is the thing an administrator came to
               * this section to do. Hidden rather than disabled with nothing to grant — a dialog
               * over an empty list could only explain its own emptiness.
               */}
              {/* Not in the personal edition, where every Bot has every tool already. */}
              {!personal && server.tools.length > 0 && roster.any ? (
                <Button
                  onClick={() => {
                    setSelectedBots(new Map());
                    setSelectedRefs(new Set());
                    setToolSearch("");
                    setGrantFailures([]);
                    setDialog("grant");
                  }}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Grant tools…
                </Button>
              ) : null}
            </div>
          }
          description={
            personal
              ? // The setting by the name Settings > Approvals gives it, so a person can find it there.
                `Every Bot can use these. While ${ASK_BEFORE_TITLE} is set to ${ASK_BEFORE_LABELS.every}, a Bot asks you before it uses one that makes changes.`
              : "A Bot only sees the tools it has been given. Each call is checked when it happens, so removing access applies from the next call."
          }
          title="Tools"
        >
          <SkippedToolsNotice
            names={server.skippedTools ?? []}
            serverId={personal ? key : undefined}
          />
          {server.tools.length === 0 ? (
            <PageEmpty icon={IconTool} title="No tools listed">
              {/*
               * A server that signs each person in lists its tools once somebody has. The personal
               * edition's one person is pointed at the Connect above; an admin is never told to
               * connect their own account for it.
               */}
              {server.signIn && (!youConnected || withdrawn)
                ? personal
                  ? `Connect your ${vendorNameOf(title)} account to see its tools.`
                  : listsToolsOnceConnected(title)
                : (toolsListError(server.lastError, {
                    title,
                    personal,
                    connectAbove: true,
                  })?.text ?? "Refresh tools to check again.")}
            </PageEmpty>
          ) : (
            /*
             * A page at a time, with a search: an app can offer hundreds of tools. Each row says how
             * many Bots hold it, not which; the names are one click away on the tool's own page.
             */
            <AppToolRows
              appId={key}
              appName={title}
              botCount={botCount}
              countPending={roster.pending}
              listed={listed}
              personal={personal}
            />
          )}

          {/*
           * The same grants, from the Bot's end.
           *
           * In this section rather than one of its own, because it is not a second subject: the
           * list above is one action and every Bot, and these rows are one Bot and every action.
           * Which way round somebody wants it depends on what they came here to do — write a rule
           * about an action, or set a Bot up — and an app of a hundred and sixty-seven actions is
           * only approachable from this end.
           */}
          {!personal && server.tools.length > 0 && roster.any ? (
            <>
              <p className="mt-8 font-medium text-sm">By Bot</p>
              {/*
               * A row per Bot saying whose it is, each person's copy of one Bot gathered under one
               * row that opens (`BotRows`): under Admin this is every Bot in the organization, and
               * a list of names alone drew "General Assistant" once per person. A page at a time,
               * by name, with a search that asks the server (`PagedBots`).
               */}
              <PagedBots empty={null} holders={holders} scope={scope}>
                {({ bots, more }) => (
                  <BotRows
                    bots={bots}
                    copies={(group, partial) => {
                      const holding = group.filter((bot) =>
                        server.tools.some((tool) =>
                          tool.grantedTo.includes(bot.id),
                        ),
                      ).length;
                      return holding === 0
                        ? partial
                          ? "None of these can call its actions."
                          : "None can call its actions."
                        : partial
                          ? `${holding} of these can call some of its actions.`
                          : `${holding} of ${group.length} can call some of its actions.`;
                    }}
                    more={more}
                    row={(bot) => ({
                      note: bot.hidden
                        ? "Hidden from your roster. Turn this connector's actions on or off one at a time."
                        : "Turn this connector's actions on or off one at a time.",
                      // A real link with no children: children passed to `render` replace the row's own.
                      render: <Link {...paths.pluginBot(key, bot.id)} />,
                      action: (
                        <>
                          {/*
                           * Only on a Shared app: a Personal one has no one account behind it for a
                           * Bot to stand with, so there is nothing here to approve.
                           */}
                          {shared ? (
                            <BotApprovalText botId={bot.id} serverId={key} />
                          ) : null}
                          <span className="text-muted-foreground text-xs">
                            {heldSummary(
                              server.tools.filter((tool) =>
                                tool.grantedTo.includes(bot.id),
                              ).length,
                              server.tools.length,
                            )}
                          </span>
                          <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                        </>
                      ),
                    })}
                  />
                )}
              </PagedBots>
            </>
          ) : null}
        </PageSection>
      ) : null}

      {/*
       * Only when there is something to say. An empty section here would teach a reader to scroll past
       * a heading that is usually blank, which is the opposite of the point.
       *
       * Its own section rather than rows inside Tools, because these are not tools: they are not
       * listed by the vendor, there is no page to open for one, and putting them in the same list
       * would make the count above it wrong.
       */}
      {!personal && server && server.withdrawn.length > 0 ? (
        <PageSection
          description="This vendor no longer lists these. No Bot sees them, and none can call them. The access is still saved, and comes back if the vendor lists the tool again. To remove it, use the Bot's own page."
          title="Given but no longer listed"
        >
          <PageRows>
            {server.withdrawn.map((held, index) => (
              <React.Fragment key={held.ref}>
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle className="line-clamp-none font-mono text-xs [overflow-wrap:anywhere]">
                      {held.name}
                    </ItemTitle>
                    <ItemDescription>
                      Not listed by {title}
                      {server.toolsRefreshedAt ? ` as of the last refresh` : ""}
                      .
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    {roster.pending ? null : (
                      <span className="text-muted-foreground text-xs">
                        {reachWords(held.grantedTo.length, botCount)}
                      </span>
                    )}
                  </ItemActions>
                </Item>
                {index !== server.withdrawn.length - 1 && <Separator />}
              </React.Fragment>
            ))}
          </PageRows>
        </PageSection>
      ) : null}

      <Dialog
        onOpenChange={(open) => setDialog(open ? dialog : null)}
        open={dialog !== null && dialog !== "grant"}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {dialog === "client"
                ? `OAuth client for ${title}`
                : dialog === "instance"
                  ? `Instance host for ${title}`
                  : `Access token for ${title}`}
            </DialogTitle>
            <DialogDescription>
              {dialog === "client"
                ? `From the vendor's console. The secret is saved in ${vaultOwner}'s vault and never shown again.`
                : dialog === "instance"
                  ? "Your own hostname with this vendor. It is checked against the vendor's pattern before it is saved."
                  : `Saved in ${vaultOwner}'s vault and never shown again.`}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4">
            <FieldGroup>
              {dialog === "client" ? (
                <>
                  <Field>
                    <FieldLabel htmlFor="client-id">Client ID</FieldLabel>
                    <Input
                      id="client-id"
                      onChange={(event) =>
                        setClient((c) => ({
                          ...c,
                          clientId: event.target.value,
                        }))
                      }
                      value={client.clientId}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="client-secret">
                      Client secret
                    </FieldLabel>
                    <Input
                      id="client-secret"
                      onChange={(event) =>
                        setClient((c) => ({
                          ...c,
                          clientSecret: event.target.value,
                        }))
                      }
                      type="password"
                      value={client.clientSecret}
                    />
                  </Field>
                </>
              ) : dialog === "instance" ? (
                <Field>
                  <FieldLabel htmlFor="instance-host">Instance host</FieldLabel>
                  <Input
                    id="instance-host"
                    onChange={(event) => setInstanceHost(event.target.value)}
                    placeholder="https://your-instance.service-now.com"
                    value={instanceHost}
                  />
                </Field>
              ) : (
                <Field>
                  <FieldLabel htmlFor="access-token">Access token</FieldLabel>
                  <Input
                    id="access-token"
                    onChange={(event) => setToken(event.target.value)}
                    type="password"
                    value={token}
                  />
                </Field>
              )}
            </FieldGroup>
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button onClick={() => setDialog(null)} size="sm" variant="ghost">
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (!server) {
                  // Opened by Connect: Save adds it, and an app reached as you goes on to its sign-in.
                  if (auth === "user-oauth") consent.claim();
                  void add()
                    .then((added) => {
                      if (added) return signInOnceAdded();
                      consent.drop();
                    })
                    .catch(() => consent.drop());
                  return;
                }
                if (dialog === "client") {
                  const thenConnect = connectAfterClient.current;
                  connectAfterClient.current = false;
                  if (thenConnect) consent.claim();
                  registerClient.mutate(
                    { serverId: key, ...client },
                    {
                      onSuccess: () => {
                        if (thenConnect) connectSelf.mutate(key);
                      },
                      onError: () => consent.drop(),
                    },
                  );
                }
                setDialog(null);
              }}
              size="sm"
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/*
       * Who first, then what: the decision arrives as "set this Bot up", not as a list of tools
       * looking for an owner. Both groups get a select-all; the warning-coloured heading and the footer's
       * "N of which change things" are what keep a bulk write grant a read decision, not a blind one.
       */}
      {server ? (
        <Dialog
          onOpenChange={(open) => setDialog(open ? dialog : null)}
          open={dialog === "grant"}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Grant tools</DialogTitle>
              <DialogDescription>
                Each Bot's grant is one row in {paths.auditLabel}. Tools that
                change things are still checked against the boundaries on every
                call.
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="mt-4 space-y-5 overflow-y-auto">
              {/*
               * What the last Grant couldn't do, Bot by Bot, with the server's reason. The Bots it
               * gave them to are done; those named here stay chosen, so Try again asks for them.
               */}
              {grantFailures.length > 0 ? (
                <div
                  className={`rounded-md border border-destructive/40 p-3 text-sm ${statusWash.destructive}`}
                  role="alert"
                >
                  <p className="font-medium text-destructive">
                    {`Couldn't grant to ${grantFailures.length} of the Bots you chose. The others have the tools.`}
                  </p>
                  <ul className="mt-2 space-y-1">
                    {grantFailures.map((failed) => (
                      <li key={failed.agentId}>
                        <span className="font-medium">
                          {chosenName(failed.agentId)}
                        </span>
                        {": "}
                        <span className="text-muted-foreground">
                          {failureSaid(
                            failureOf(
                              failed.failure,
                              "Couldn't change that Bot.",
                            ),
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {/*
               * Each set of tickboxes is a group named by its own heading, so a screen reader
               * reaching a bare tool name is told which list it is in. "Changes things" is the whole
               * warning on those, and it is a heading a sighted reader cannot miss and a listener
               * would otherwise never hear.
               *
               * A `fieldset` because that is what a group of tickboxes is, named by the heading
               * already on screen rather than by a `legend` duplicating it. `min-w-0` undoes the
               * one thing a fieldset brings that a div did not: a min-content floor that a long
               * tool name would push the dialog out to.
               */}
              <fieldset aria-labelledby="grant-to-heading" className="min-w-0">
                <p className="mb-2 font-medium text-sm" id="grant-to-heading">
                  To
                </p>
                {/*
                 * By name, each name's copies together: the order the By Bot rows have. A page at a
                 * time with a search that asks the server (`PagedBots`): under Admin this is every
                 * Bot in the organization. A name more than one Bot here has says whose each is.
                 */}
                <PagedBots
                  className="mt-0 mb-2"
                  empty={null}
                  holders={holders}
                  label="Search Bots to grant to"
                  scope={scope}
                >
                  {({ bots }) => {
                    const labels = botLabels([
                      ...bots,
                      ...selectedBots.values(),
                    ]);
                    return (
                      <div className="max-h-48 space-y-2 overflow-y-auto">
                        {bots.map((bot) => (
                          <div className="flex items-center gap-2" key={bot.id}>
                            <Checkbox
                              checked={selectedBots.has(bot.id)}
                              id={`grant-bot-${bot.id}`}
                              onCheckedChange={() =>
                                setSelectedBots((previous) =>
                                  toggledBot(previous, bot),
                                )
                              }
                            />
                            <label
                              className="text-sm"
                              htmlFor={`grant-bot-${bot.id}`}
                            >
                              {labels.get(bot.id) ?? bot.name}
                            </label>
                          </div>
                        ))}
                      </div>
                    );
                  }}
                </PagedBots>
              </fieldset>
              {/*
               * An app can offer hundreds of tools: a search over what each row says and its stored
               * name (`toolMatches`), as the Tools list above has. Each row is the tool in words and
               * what it does in one sentence, never its stored name.
               */}
              <SearchInput
                aria-label="Search tools to grant"
                maxLength={SEARCH_MAX}
                onChange={(event) => setToolSearch(event.target.value)}
                placeholder="Search tools"
                value={toolSearch}
              />
              {shownReads.length === 0 && shownWrites.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  {`No tool matches "${toolSearch.trim()}".`}
                </p>
              ) : null}
              <div className="max-h-64 space-y-5 overflow-y-auto">
                {shownReads.length > 0 ? (
                  <fieldset
                    aria-labelledby="grant-reads-heading"
                    className="min-w-0"
                  >
                    <div className="mb-1 flex items-center justify-between">
                      <p
                        className="font-medium text-sm"
                        id="grant-reads-heading"
                      >
                        Reads
                      </p>
                      <Button
                        onClick={() =>
                          setSelectedRefs((previous) => {
                            const next = new Set(previous);
                            for (const tool of shownReads) next.add(tool.ref);
                            return next;
                          })
                        }
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        Select all
                      </Button>
                    </div>
                    <GrantToolChecks
                      app={key}
                      onToggle={(ref) =>
                        setSelectedRefs((previous) => toggled(previous, ref))
                      }
                      selected={selectedRefs}
                      tools={shownReads}
                    />
                  </fieldset>
                ) : null}
                {shownWrites.length > 0 ? (
                  <fieldset
                    aria-labelledby="grant-writes-heading"
                    className="min-w-0"
                  >
                    <div className="mb-1 flex items-center justify-between">
                      <p
                        className="font-medium text-warning text-sm"
                        id="grant-writes-heading"
                      >
                        Changes things
                      </p>
                      <Button
                        onClick={() =>
                          setSelectedRefs((previous) => {
                            const next = new Set(previous);
                            for (const tool of shownWrites) next.add(tool.ref);
                            return next;
                          })
                        }
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        Select all
                      </Button>
                    </div>
                    <GrantToolChecks
                      app={key}
                      onToggle={(ref) =>
                        setSelectedRefs((previous) => toggled(previous, ref))
                      }
                      selected={selectedRefs}
                      tools={shownWrites}
                    />
                  </fieldset>
                ) : null}
              </div>
            </DialogBody>
            <DialogFooter className="mt-4 items-center">
              {/* What is about to happen, in one sentence, before it does. */}
              {selectedRefs.size > 0 && chosenNames.length > 0 ? (
                <p className="flex-1 text-muted-foreground text-xs">
                  {`Grant ${selectedRefs.size} ${
                    selectedRefs.size === 1 ? "tool" : "tools"
                  } to ${chosenNames.join(", ")}.${
                    chosenWrites > 0
                      ? ` ${chosenWrites} ${
                          chosenWrites === 1 ? "changes" : "change"
                        } things.`
                      : ""
                  }`}
                </p>
              ) : null}
              <Button onClick={() => setDialog(null)} size="sm" variant="ghost">
                Cancel
              </Button>
              <Button
                disabled={
                  granting !== null ||
                  selectedBots.size === 0 ||
                  selectedRefs.size === 0
                }
                onClick={() => void grantSelected([...selectedBots.keys()])}
                size="sm"
              >
                {/* Bots finished of Bots chosen, once there is more than one to count. */}
                {granting
                  ? granting.total > 1
                    ? `Granting… ${granting.done} of ${granting.total} Bots done`
                    : "Granting…"
                  : grantFailures.length > 0
                    ? "Try again"
                    : "Grant"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </PageShell>
  );
}
