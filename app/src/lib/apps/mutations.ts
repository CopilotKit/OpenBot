import {
  type MutationFunctionContext,
  mutationOptions,
  type QueryClient,
} from "@tanstack/react-query";
import {
  createApp,
  deleteApp,
  refreshApp,
  replaceApp,
  sendMcpAppRequest as sendMcpAppRequestApi,
  setAppAccountMode,
  setAppOAuthClient,
  updateApp,
} from "@/lib/api/generated/apps/apps";
import type {
  AddAppFromDirectory,
  App,
  McpAppRequest,
  McpAppRequestResult,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import type { Failure } from "@/lib/load-failure";
import { changedList } from "@/lib/optimistic-lists";
import {
  pressedInPlace,
  putApp,
  refreshPluginsInBackground,
  settledOn,
} from "@/lib/plugins/mutations";
import type { SharedUseApproval } from "@/lib/plugins/shared-use";
import {
  appKeys,
  appsQueryOptions,
  catalogueQueryOptions,
  type DirectoryApp,
} from "./queries";

/**
 * Writes to the apps this OpenBot has added, through the API's generated client: adding one (from
 * the catalogue, from the wider directory, or by a server's address), removing it, asking it what it
 * offers, choosing whose account it acts in and who may give it to a Bot, and its OAuth client.
 *
 * Every one refetches everything the plugin screens read when it settles, refused or not
 * (`invalidatePlugins`): a refused add can still have written the app before its actions were read.
 * Behind the screen (`refreshPluginsInBackground`): what the server answered goes on the list of
 * apps at once, and the press is done when the server answers, not once every list is read again.
 * In `onSettled`, which the screens' own `onSuccess` and `onError` over these options don't replace.
 */

/** The writes that change an app in place (who may give it, every Bot), for the refetch to wait on. */
export const appSettingMutationKey = [...appKeys.all, "setting"] as const;

/** One app on the list of apps with a change drawn in, by its id. */
const changedApp =
  (change: (app: App) => App) =>
  (apps: App[], { serverId }: { serverId: string }) =>
    apps.map((app) => (app.id === serverId ? change(app) : app));

const FALLBACK = "That didn't work. Try again.";

/** A catalogue entry to add, by its key; the catalogue supplies the address. */
export type CuratedServerInput = {
  key: string;
  /** The organization's own host, for a vendor that gives every customer one. */
  instanceHost?: string;
  /** The vault credential it is reached with, for an entry reached with a key. */
  credentialId?: string;
};

/** Add an entry of OpenBot's own catalogue (createApp, from a directory entry). An admin's. */
export function addCuratedServerMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: CuratedServerInput): Promise<App> =>
      createApp(
        organizationId(),
        {
          from: "directory",
          directoryEntryId: `catalogue:${input.key}`,
          ...(input.instanceHost ? { instanceHost: input.instanceHost } : {}),
          ...(input.credentialId ? { credentialId: input.credentialId } : {}),
        },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSettled: (app) => {
      if (app) putApp(queryClient, app);
      refreshPluginsInBackground(queryClient);
    },
  });
}

/** What a person types to add an MCP server from Connections. */
export type AddServerByUrlInput = {
  title: string;
  url: string;
  /** A key the server gave them, for a server that needs one. Only an admin may send it. */
  token?: string;
  /** The header the key is sent in, for a server that reads it from its own (x-api-key). Only with token. */
  tokenHeader?: string;
};

/**
 * What adding a server by its address came to. A refusal is an answer here, not a failure: the
 * server needed a key, the admin's MCP allowlist doesn't include it, or it is already added. The
 * screen draws each of them, so they come back as values rather than as a thrown error.
 */
export type AddServerByUrlOutcome =
  | { added: true; server: App; signIn: boolean }
  | {
      added: false;
      /** The refusal kept whole, not as its words, so a hold is drawn calmly (`failureSaid`). */
      error: Failure;
      /** `needs-key` or `not-approved`, when the refusal is one the screen can offer a step for. */
      code?: "needs-key" | "not-approved";
      /** The app already added at this address, when that is why. */
      serverId?: string;
    };

/**
 * Add an MCP server by its address, from Connections (createApp, by address). The server is asked
 * how it is reached and the answer comes back on `signIn`: true means each person signs in to it
 * next.
 */
export function addServerByUrlMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (
      input: AddServerByUrlInput,
    ): Promise<AddServerByUrlOutcome> => {
      try {
        const server = await createApp(
          organizationId(),
          {
            from: "address",
            title: input.title,
            url: input.url,
            ...(input.token ? { token: input.token } : {}),
            ...(input.token && input.tokenHeader
              ? { tokenHeader: input.tokenHeader }
              : {}),
          },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: "Couldn't add that server. Try again." },
        );
        return { added: true, server, signIn: server.signIn };
      } catch (thrown) {
        if (!(thrown instanceof ClientError)) throw thrown;
        return {
          added: false,
          error: thrown,
          ...(thrown.code === "APP_NEEDS_KEY"
            ? { code: "needs-key" as const }
            : thrown.code === "APP_NOT_APPROVED"
              ? { code: "not-approved" as const }
              : {}),
          ...(typeof thrown.body?.appId === "string"
            ? { serverId: thrown.body.appId }
            : {}),
        };
      }
    },
    onSettled: (outcome) => {
      if (outcome?.added) putApp(queryClient, outcome.server);
      refreshPluginsInBackground(queryClient);
    },
  });
}

/**
 * A server reached as the signed-in person through the app OpenBot is part of (replaceApp with
 * hostToken): its token endpoint, and the scope OpenBot asks it for, if any.
 */
export type HostTokenInput = { tokenEndpoint: string; scope?: string };

/**
 * The ids the server keeps for itself, which replaceApp refuses for a server added by its address:
 * OpenBot's memory tools, the screens of the apps people connect through OpenBot and of
 * Connections, and the ids those apps are added under. A catalogue entry's key is kept too, and is
 * passed in, since the catalogue is read from the server.
 */
const KEPT_IDS: ReadonlySet<string> = new Set([
  "memory",
  "composio",
  "arcade",
  "new",
  "browse",
  "slack",
  "github",
]);
const KEPT_ID_PREFIXES = ["composio-", "arcade-"] as const;

/**
 * An id for a server added at an id of its own (replaceApp), from its name, as createApp makes one:
 * lower-case letters, numbers and hyphens, at most 34 before a number is added. A name that lands
 * on an id the server keeps (a catalogue entry's, a screen's, memory) starts with `mcp-` instead,
 * so "GitHub" is added as `mcp-github`. One an app here already has gets `-2`, `-3`…, since
 * replaceApp at a taken id replaces that app.
 */
export function appIdFor(
  title: string,
  taken: ReadonlySet<string>,
  catalogueKeys: ReadonlySet<string>,
): string {
  let base = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 34)
    .replace(/-+$/g, "");
  if (base.length < 2) base = `mcp-${base || "server"}`.replace(/-+$/g, "");
  const kept = (id: string) =>
    catalogueKeys.has(id) ||
    KEPT_IDS.has(id) ||
    KEPT_ID_PREFIXES.some((prefix) => id.startsWith(prefix));
  if (kept(base)) base = `mcp-${base}`.slice(0, 34).replace(/-+$/g, "");
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Reach a server added by its address as the signed-in person through the app OpenBot is part of,
 * change its token endpoint, or stop (`hostToken: null`): replaceApp at the server's own id, with
 * its name and address as they are. An admin's, and only where getDeployment says hostTokenApps.
 *
 * replaceApp keeps a key the server has when none is sent, and refuses hostToken beside it, so a
 * server with a key is not offered this: it is removed and added again with a token endpoint.
 * Stopped, the server is reached with nothing until an admin gives it a key. `id` absent adds a
 * new server, at an id made from its name that no app here has and the server doesn't keep.
 */
export function setHostTokenMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: {
      id?: string;
      title: string;
      url: string;
      hostToken: HostTokenInput | null;
    }): Promise<App> => {
      const id =
        input.id ??
        appIdFor(
          input.title,
          new Set(
            (
              await queryClient.fetchQuery({
                ...appsQueryOptions(),
                staleTime: 0,
              })
            ).map((app) => app.id),
          ),
          new Set(
            (await queryClient.fetchQuery(catalogueQueryOptions())).map(
              (entry) => entry.key,
            ),
          ),
        );
      return replaceApp(
        organizationId(),
        id,
        {
          title: input.title,
          url: input.url,
          hostToken: input.hostToken
            ? {
                tokenEndpoint: input.hostToken.tokenEndpoint,
                ...(input.hostToken.scope
                  ? { scope: input.hostToken.scope }
                  : {}),
              }
            : null,
        },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't save how this server is reached. Try again." },
      );
    },
    onSettled: (app) => {
      if (app) putApp(queryClient, app);
      refreshPluginsInBackground(queryClient);
    },
  });
}

/** A directory entry to add, and, for an entry listed as a sign-in in place of its key, `key`. */
export type DirectoryAppInput = {
  directoryEntryId: string;
  /** Add it with its key instead, as its own app (the entry's `keyVersion`). */
  connectsWith?: AddAppFromDirectory["connectsWith"];
};

/**
 * A directory entry as the server just answered its add: on every read of the directory (a search's
 * list, Browse apps' pages, a popular pick) the entry names the app it was added as, or its key
 * version does, so its row draws the app's own state (not connected, connected) from the list of
 * apps at once. Without it the row went back to Connect until the directory had been read again.
 */
function putDirectoryAppAdded(
  queryClient: QueryClient,
  input: DirectoryAppInput,
  appId: string,
): void {
  const added = (entries: DirectoryApp[]) =>
    entries.map((entry) =>
      entry.id !== input.directoryEntryId
        ? entry
        : input.connectsWith === "key"
          ? entry.keyVersion
            ? { ...entry, keyVersion: { ...entry.keyVersion, appId } }
            : entry
          : { ...entry, appId },
    );
  queryClient.setQueriesData({ queryKey: appKeys.all }, (data: unknown) => {
    // Browse apps' popular picks: one page, not a list of pages.
    if (
      data &&
      typeof data === "object" &&
      !Array.isArray(data) &&
      !("pages" in data) &&
      Array.isArray((data as { apps?: unknown }).apps)
    ) {
      const page = data as { apps: DirectoryApp[] };
      return { ...page, apps: added(page.apps) };
    }
    return changedList<DirectoryApp>(data, "apps", (entries) =>
      // The list of apps and the catalogue are under the same key; only directory entries change.
      entries.some((entry) => entry.id === input.directoryEntryId)
        ? added(entries)
        : entries,
    );
  });
}

/**
 * Add an app of the wider directory (createApp, from a directory entry), named by its entry's id.
 * An admin's. Answers the new app's id, which is what a sign-in started on the same press is asked
 * against, or the key form opened for the key version.
 */
export function addDirectoryAppMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (
      input: DirectoryAppInput,
      context: MutationFunctionContext,
    ): Promise<string> => {
      try {
        const app = await createApp(
          organizationId(),
          {
            from: "directory",
            directoryEntryId: input.directoryEntryId,
            ...(input.connectsWith ? { connectsWith: input.connectsWith } : {}),
          },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: "That app could not be added." },
        );
        /*
         * On the list of apps as the server answered it, before the press goes on: the page a press
         * opens next (the app's key form, its sign-in) finds the app there at once. The answer is
         * the app's id, which is what every caller goes on with, so the app is put here.
         */
        putApp(context.client, app);
        putDirectoryAppAdded(context.client, input, app.id);
        return app.id;
      } catch (thrown) {
        /*
         * ALREADY HERE IS THE ANSWER, NOT A FAILURE. An entry the directory offers as a sign-in
         * (Fireflies, through its own server) is refused 409 where that server is already added,
         * naming it. The press wanted that app, so it goes on with the app that stands: a Reconnect
         * that re-added Fireflies was refused three times and never reached the connect.
         */
        if (
          thrown instanceof ClientError &&
          thrown.code === "APP_ALREADY_ADDED" &&
          typeof thrown.body?.appId === "string"
        ) {
          putDirectoryAppAdded(context.client, input, thrown.body.appId);
          return thrown.body.appId;
        }
        throw thrown;
      }
    },
    onSettled: () => refreshPluginsInBackground(queryClient),
  });
}

/**
 * Ask an app what it offers now (refreshApp), which is what makes a newly-added action appear. The
 * generated client encodes the id, which matters here: a server's id is whatever an admin chose.
 */
export function refreshPluginServerMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    // The app as it answers now, its actions read again.
    mutationFn: (serverId: string): Promise<App> =>
      refreshApp(
        organizationId(),
        serverId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSettled: (app) => {
      if (app) putApp(queryClient, app);
      refreshPluginsInBackground(queryClient);
    },
  });
}

/** Remove an app for everybody (deleteApp). Safe to press again if it stopped partway. */
export function removePluginServerMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (serverId: string) => {
      await deleteApp(
        organizationId(),
        serverId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      );
    },
    // Off the list of apps once the server has removed it, never before: until then Bots use it.
    onSettled: (_done, error, serverId) => {
      if (!error)
        queryClient.setQueryData<App[]>(appKeys.list(), (apps) =>
          apps?.filter((app) => app.id !== serverId),
        );
      refreshPluginsInBackground(queryClient);
    },
  });
}

/** The deployment's OAuth client for a vendor reached as the person asking. */
export type OAuthClientInput = {
  serverId: string;
  clientId: string;
  clientSecret: string;
};

/**
 * Set this OpenBot's OAuth client for a catalogue app reached as the person asking
 * (setAppOAuthClient).
 *
 * Its own write rather than a field on adding the app, because it has its own lifetime: a client is
 * rotated without the app being added again. It is recorded against the app, so it can only happen
 * once the app exists, which is why the page chains it rather than sending both at once.
 */
export function registerOAuthClientMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: OAuthClientInput) => {
      await setAppOAuthClient(
        organizationId(),
        input.serverId,
        { clientId: input.clientId, clientSecret: input.clientSecret },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "That OAuth client could not be registered." },
      );
    },
    /*
     * Waited for, on the list of apps alone: what a registered client makes of the app (whether it
     * has a credential, how it signs people in) is the server's to work out and is not in its
     * answer, and the page draws it from that list. Every other plugin read is refreshed behind it.
     */
    onSettled: () => settledOn(queryClient, appKeys.list()),
  });
}

/**
 * Who may give an app to a Bot (updateApp): any Bot's owner, for their own Bot, or only an admin.
 */
export function setOwnerGrantsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      serverId: string;
      ownerGrants: "any" | "admin";
    }) => {
      await updateApp(
        organizationId(),
        variables.serverId,
        { ownerGrants: variables.ownerGrants },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't change who can give this app." },
      );
    },
    // The switch moves when pressed, and goes back with the server's reason on a refusal.
    ...pressedInPlace<
      { serverId: string; ownerGrants: "any" | "admin" },
      App[]
    >(queryClient, {
      mutationKey: appSettingMutationKey,
      queryKey: appKeys.list(),
      apply: (apps, variables) =>
        changedApp((app) => ({
          ...app,
          ownerGrants: variables.ownerGrants,
          ownerGrantsChosen: variables.ownerGrants,
        }))(apps, variables),
    }),
  });
}

/**
 * Give an app to every Bot in the organization, Bots made later included, or take back what giving
 * it to every Bot gave (updateApp). What a Bot was given any other way stays. An admin's.
 */
export function setEveryBotMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { serverId: string; everyBot: boolean }) => {
      await updateApp(
        organizationId(),
        variables.serverId,
        { everyBot: variables.everyBot },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't change which Bots can use this app." },
      );
    },
    /*
     * The switch moves when pressed. Which Bots that gives the app is the server's to work out, and
     * the refetch behind the screen brings it.
     */
    ...pressedInPlace<{ serverId: string; everyBot: boolean }, App[]>(
      queryClient,
      {
        mutationKey: appSettingMutationKey,
        queryKey: appKeys.list(),
        apply: (apps, variables) =>
          changedApp((app) => ({ ...app, everyBot: variables.everyBot }))(
            apps,
            variables,
          ),
      },
    ),
  });
}

/**
 * What switching an app's account mode would do, asked before it is done.
 *
 * `wouldRevoke` is who loses their account: a person's own connection when the switch is into
 * Shared, or the deployment's shared one when it is switched back out of it. `bots` is every Bot
 * that uses the app when switching to Shared (empty when switching to Personal), each with the
 * approval the switch would give it.
 */
export type AccountModePreview = {
  mode: "personal" | "shared";
  wouldRevoke: { holder: "person" | "deployment"; count: number };
  bots: { botId: string; exposure: SharedUseApproval }[];
};

/**
 * Ask what switching an app to this mode would change, without changing anything: the same
 * operation (setAppAccountMode) with `validateOnly`, so a preview is the real switch asked not to
 * commit rather than a second endpoint to keep in step with it.
 */
export async function accountModePreview(
  serverId: string,
  mode: "personal" | "shared",
): Promise<AccountModePreview> {
  const change = await setAppAccountMode(
    organizationId(),
    serverId,
    { mode, validateOnly: true },
    { "Idempotency-Key": idempotencyKey() },
    { fallback: "What the switch would change could not be read." },
  );
  return {
    mode: change.mode,
    wouldRevoke: change.accountsEnded,
    bots: change.bots.map((bot) => ({
      botId: bot.botId,
      exposure: bot.approval,
    })),
  };
}

/**
 * Switch an app's account mode for real. `approvals` carries the admin's narrowed approvals, keyed by
 * Bot id, for Bots the preview listed; a Bot not named gets the approval the preview listed.
 */
export function setAccountModeMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      serverId: string;
      mode: "personal" | "shared";
      approvals?: Record<string, SharedUseApproval>;
    }) => {
      const change = await setAppAccountMode(
        organizationId(),
        variables.serverId,
        {
          mode: variables.mode,
          ...(variables.approvals ? { approvals: variables.approvals } : {}),
        },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "The switch did not finish, and nothing was changed." },
      );
      return change.mode;
    },
    /*
     * The mode the server answered goes on the app at once, so the page the dialog closes onto says
     * it. What else the switch ended or gave is read again behind the screen.
     */
    onSettled: (mode, _error, { serverId }) => {
      if (mode)
        queryClient.setQueryData<App[]>(appKeys.list(), (apps) =>
          apps?.map((app) =>
            app.id === serverId ? { ...app, accountMode: mode } : app,
          ),
        );
      refreshPluginsInBackground(queryClient);
    },
  });
}

/** What an app's widget asked for: its own page, or one of its own app's actions. */
export type McpAppAsk = {
  botId: string;
  appId: string;
  method: McpAppRequest["method"];
  params: Record<string, unknown>;
  conversationId?: string;
};

/** The app's answer to its widget, or why OpenBot didn't send the request. */
export type McpAppAnswer =
  | { outcome: "done"; result: Record<string, unknown> }
  | { outcome: "refused"; refusal: string };

/**
 * Send one request from an MCP Apps widget back through the Bot that drew it (sendMcpAppRequest):
 * read the widget's page, or run one of its own app's actions under the Bot's grant, rules and
 * audit trail. A one-shot call during a conversation, so a plain function and not a mutation: it
 * has nothing to cache or invalidate.
 *
 * Fails closed and never throws: a refusal is the server's sentence, an outcome this app doesn't
 * know yet is read as refused, and a request that never got an answer says so.
 */
export async function sendMcpAppRequest(ask: McpAppAsk): Promise<McpAppAnswer> {
  let answer: McpAppRequestResult;
  try {
    answer = await sendMcpAppRequestApi(
      organizationId(),
      ask.botId,
      ask.appId,
      {
        method: ask.method,
        params: ask.params,
        ...(ask.conversationId ? { conversationId: ask.conversationId } : {}),
      },
      { "Idempotency-Key": idempotencyKey() },
      { fallback: MCP_APP_UNREACHED },
    );
  } catch (error) {
    return {
      outcome: "refused",
      refusal: error instanceof ClientError ? error.message : MCP_APP_UNREACHED,
    };
  }
  if (answer.outcome === "done")
    return { outcome: "done", result: answer.result ?? {} };
  return { outcome: "refused", refusal: answer.refusal ?? MCP_APP_REFUSED };
}

/** Why a widget's request has no answer, when the server never gave one. */
export const MCP_APP_UNREACHED =
  "Couldn't reach the app. Try again in a moment.";

/** Why, when the server refused and gave no sentence of its own. */
export const MCP_APP_REFUSED = "OpenBot didn't send that to the app.";
