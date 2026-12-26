import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  approveAppAccessRequest,
  createAppAccessRequest,
  deleteAppAccessRequest,
  dismissAppAccessRequest,
} from "@/lib/api/generated/app-access-requests/app-access-requests";
import {
  approveBotApp,
  giveBotApp as giveBotAppOperation,
  takeBackBotApp,
} from "@/lib/api/generated/bot-grants/bot-grants";
import type { AppAccessApproval } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import {
  invalidateAppConnection,
  invalidatePlugins,
} from "@/lib/plugins/mutations";
import {
  type AppAccess,
  type AppAccessInbox,
  type AppAccessRequest,
  accessRequestOf,
  appAccessKeys,
} from "./queries";

const FALLBACK = "That request could not be sent.";

/*
 * EVERY PLUGIN SCREEN, AND ON `onSettled`, for the reason `invalidatePlugins` in
 * `lib/plugins/mutations.ts` sets out: approving does several durable things in a row — switch the
 * app on, grant its tools, record a Shared approval — and a refusal partway leaves the earlier ones
 * standing. The app-access keys sit under `pluginKeys.all`, so one invalidation covers the Bot page,
 * the card, the inbox and the plugin screens the approval just changed.
 *
 * BEHIND THE SCREEN (`inBackground`). Returned from `onSettled`, it held every press until every
 * plugin list on screen had been read again: an admin's Approve said "Approving…" for the server's
 * answer and then for the whole inbox, page by page. What the server answered goes into the reads
 * the press is drawn from first (below), and the refetch corrects the rest.
 */
const refresh = (queryClient: QueryClient) =>
  inBackground(invalidatePlugins(queryClient));

/** Every read of one Bot's apps: its list, and each app a card asked about (any `actions`). */
const botReads = (agentId: string) => appAccessKeys.bot(agentId);

/**
 * One request off every inbox and off the person's own list, once the server has approved,
 * dismissed or withdrawn it: the row leaves when the server has answered, never before.
 */
function withoutRequest(queryClient: QueryClient, id: string) {
  queryClient.setQueriesData<AppAccessInbox>(
    { queryKey: appAccessKeys.inboxes },
    (inbox) => {
      const gone = inbox?.requests.find((request) => request.id === id);
      if (!inbox || !gone) return inbox;
      const byApp = { ...inbox.counts.byApp };
      const left = (byApp[gone.appKey] ?? 1) - 1;
      if (left > 0) byApp[gone.appKey] = left;
      else delete byApp[gone.appKey];
      return {
        requests: inbox.requests.filter((request) => request.id !== id),
        counts: { total: Math.max(inbox.counts.total - 1, 0), byApp },
      };
    },
  );
  queryClient.setQueryData<AppAccessRequest[]>(appAccessKeys.mine, (mine) =>
    mine?.filter((request) => request.id !== id),
  );
}

/**
 * Each app the reads under `queryKey` hold (a Bot's list, or one app a card asked about), changed
 * by `change`.
 */
function eachApp(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  change: (app: AppAccess) => AppAccess,
) {
  queryClient.setQueriesData<AppAccess[] | AppAccess>({ queryKey }, (data) =>
    data === undefined
      ? data
      : Array.isArray(data)
        ? data.map(change)
        : change(data),
  );
}

/**
 * Whether this Bot holds the app, on its list of apps, as the server just answered a give, an
 * approval or a take-back: the switch on the Bot's page is drawn from it.
 */
function heldOnList(
  queryClient: QueryClient,
  agentId: string,
  app: string,
  held: Pick<AppAccess, "granted"> & Partial<Pick<AppAccess, "givenByOwner">>,
) {
  queryClient.setQueryData<AppAccess[]>(botReads(agentId), (apps) =>
    apps?.map((each) => (each.key === app ? { ...each, ...held } : each)),
  );
}

/**
 * THE ONE READ A BOT'S APP IS DRAWN FROM, WAITED FOR. Giving an app or turning it on moves it to a
 * state only the server works out (ready, or an account still to connect, or a team account to
 * approve), and the answer does not carry it; the card's button is drawn from that state, so the
 * press stays pending until this Bot's own reads are in. Never guessed: an app is shown given only
 * once the server says what it now is. Everything else the press moved is read behind the screen.
 */
const botAppsAgain = (queryClient: QueryClient, agentId: string) =>
  queryClient.invalidateQueries({ queryKey: botReads(agentId) });

/** What approving does, as the inbox and the card read it. */
function approvalOf(approval: AppAccessApproval): {
  request: AppAccessRequest;
  enabled: boolean;
  granted: string[];
} {
  return {
    request: accessRequestOf(approval.appAccessRequest),
    enabled: approval.enabled,
    granted: approval.granted,
  };
}

/**
 * Ask an administrator for access to one app on one Bot. The server decides what is asked for from
 * the app's state; a second press answers with the request already pending, with its note and
 * urgency set again.
 */
export function requestAppAccessMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      agentId: string;
      app: string;
      /** The actions asked for, for a Bot that holds the app and needs these too. */
      actions?: string[];
      /** What the person needs it for, for the admin who answers. Blank is no note. */
      note?: string;
      /** The person needs it soon. */
      urgent?: boolean;
    }): Promise<{ request: AppAccessRequest }> => ({
      request: accessRequestOf(
        await createAppAccessRequest(
          organizationId(),
          {
            botId: variables.agentId,
            appId: variables.app,
            ...actionsBody(variables.actions),
            ...(variables.note !== undefined
              ? { note: variables.note.trim() }
              : {}),
            ...(variables.urgent !== undefined
              ? { urgent: variables.urgent }
              : {}),
          },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: FALLBACK },
        ),
      ),
    }),
    /*
     * Requested once the server has filed it: the request it answered is drawn on the app it is for,
     * where the app's state asks for a request of that kind, so the card says Requested at once.
     */
    onSuccess: ({ request }, variables) =>
      eachApp(queryClient, botReads(variables.agentId), (app) =>
        app.key === request.appKey && app.requestKind === request.kind
          ? {
              ...app,
              request: {
                id: request.id,
                kind: request.kind,
                createdAt: request.createdAt,
              },
            }
          : app,
      ),
    onSettled: () => refresh(queryClient),
  });
}

/**
 * Ask an admin to add an app nobody has added yet, for everyone in the organization, with no Bot
 * named. `app` is the directory entry's slug. A second press answers the request already waiting.
 */
export function requestAppMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (app: string): Promise<AppAccessRequest> =>
      accessRequestOf(
        await createAppAccessRequest(
          organizationId(),
          { appId: app },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: "Couldn't send that request. Try again." },
        ),
      ),
    // On the person's own list as the server filed it: a second press answers the same request.
    onSuccess: (request) =>
      queryClient.setQueryData<AppAccessRequest[]>(
        appAccessKeys.mine,
        (mine) =>
          mine
            ? [...mine.filter((each) => each.id !== request.id), request]
            : mine,
      ),
    onSettled: () => refresh(queryClient),
  });
}

/** Withdraw one's own pending request. */
export function cancelAppAccessRequestMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (id: string): Promise<void> =>
      deleteAppAccessRequest(
        organizationId(),
        id,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "That request could not be withdrawn." },
      ),
    // Withdrawn once the server says so: off the lists, and off the app it was for.
    onSuccess: (_done, id) => {
      withoutRequest(queryClient, id);
      eachApp(queryClient, appAccessKeys.bots, (app) =>
        app.request?.id === id ? { ...app, request: null } : app,
      );
    },
    onSettled: () => refresh(queryClient),
  });
}

/**
 * Approve a request by doing what it asks. `refs` names the tools to grant; absent, the Bot is
 * granted the app's read-only tools only, and an app with none is answered 409 with a sentence
 * pointing at the Bot's page, where the others are chosen. Answers with what changed.
 */
export function approveAppAccessRequestMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (variables: {
      id: string;
      refs?: string[];
    }): Promise<{
      request: AppAccessRequest;
      enabled: boolean;
      granted: string[];
    }> =>
      approvalOf(
        await approveAppAccessRequest(
          organizationId(),
          variables.id,
          { "Idempotency-Key": idempotencyKey() },
          // No actions named sends no body: the Bot then gets the actions that only read.
          variables.refs ? { actions: variables.refs } : undefined,
          { fallback: "That request could not be approved." },
        ),
      ),
    /*
     * NEVER SHOWN APPROVED BEFORE THE SERVER SAYS SO. While the approval is out the row says
     * "Approving…"; it leaves the inbox when the server has approved it, not a second round trip
     * later when every inbox and plugin list has been read again. A refusal leaves it, with the
     * server's reason under it.
     */
    onSuccess: (_approval, { id }) => withoutRequest(queryClient, id),
    onSettled: () => refresh(queryClient),
  });
}

/**
 * An administrator's one press: file the request this app needs on this Bot and approve it in the
 * same step, through the inbox's own approval — the app switched on and its read-only actions
 * granted, with the trail two presses would leave. Answers with what changed, or the sentence for
 * what is missing (an OAuth client, a broker key) when it cannot be done from here.
 */
export function approveBotAppMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      agentId: string;
      app: string;
      /** The actions to give, for a Bot that holds the app and needs these too. */
      actions?: string[];
    }): Promise<{
      request: AppAccessRequest;
      enabled: boolean;
      granted: string[];
    }> =>
      approvalOf(
        await approveBotApp(
          organizationId(),
          variables.agentId,
          variables.app,
          { "Idempotency-Key": idempotencyKey() },
          actionsBody(variables.actions),
          { fallback: "Couldn't turn that connector on. Try again." },
        ),
      ),
    /*
     * Pending until the server has turned it on and this Bot's own reads say what the app is now
     * (`botAppsAgain`); the request it filed and approved never waits in an inbox.
     */
    onSuccess: async (approval, { agentId, app }) => {
      withoutRequest(queryClient, approval.request.id);
      if (approval.granted.length > 0)
        heldOnList(queryClient, agentId, app, { granted: true });
      await botAppsAgain(queryClient, agentId);
    },
    onSettled: () => inBackground(invalidateAppConnection(queryClient)),
  });
}

/**
 * Give one of your own apps to a Bot you own: its read-only actions, run on whoever is asking's own
 * account. A plain function as well as a mutation, because the New Bot sheet gives several in a row
 * right after the Bot is made, outside any one press. `key` is the Idempotency-Key, the same on
 * every try of one request.
 */
export async function giveBotApp(variables: {
  agentId: string;
  app: string;
  /** The actions to give, for a Bot that holds the app and needs these too. */
  actions?: string[];
  key?: string;
}): Promise<{ granted: string[] }> {
  const given = await giveBotAppOperation(
    organizationId(),
    variables.agentId,
    variables.app,
    { "Idempotency-Key": variables.key ?? idempotencyKey() },
    actionsBody(variables.actions),
    { fallback: "Couldn't give that connector to this Bot." },
  );
  return { granted: given.given };
}

/**
 * One press of "Let it use your Gmail", on the card or a Bot's page.
 *
 * GIVEN WHEN THE SERVER SAYS SO, NEVER BEFORE. The switch or the Allow button waits, disabled, while
 * the write is out; the Bot's page draws the app given from the server's answer, and the press stays
 * pending until this Bot's own reads say what the app is now (`botAppsAgain`), which the card's
 * button is drawn from. Every other plugin read follows behind the screen.
 */
export function giveBotAppMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: giveBotApp,
    onSuccess: async (_given, { agentId, app }) => {
      heldOnList(queryClient, agentId, app, {
        granted: true,
        givenByOwner: true,
      });
      await botAppsAgain(queryClient, agentId);
    },
    onSettled: () => inBackground(invalidateAppConnection(queryClient)),
  });
}

/**
 * Say no to one of your own apps on a Bot you own: what you gave it of the app is taken back, and
 * the server keeps that as your decision, so OpenBot never gives the Bot that app again by itself
 * from your connection, across runs and restarts. It answers the same on a Bot that holds none of
 * the app, which is how the New Bot sheet keeps an app the person unticked off the Bot it makes. A
 * plain function as well as a mutation, as {@link giveBotApp} is. `key` is the Idempotency-Key, the
 * same on every try of one request.
 */
export async function takeBackBotAppFor(variables: {
  agentId: string;
  app: string;
  key?: string;
}): Promise<{ revoked: string[] }> {
  const taken = await takeBackBotApp(
    organizationId(),
    variables.agentId,
    variables.app,
    { "Idempotency-Key": variables.key ?? idempotencyKey() },
    { fallback: "Couldn't take that connector back." },
  );
  return { revoked: taken.takenBack };
}

/** Take back what you gave a Bot you own. Anything an admin gave it stays. */
export function takeBackBotAppMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: takeBackBotAppFor,
    // Taken back once the server says so, as `giveBotAppMutationOptions` gives.
    onSuccess: async (_taken, { agentId, app }) => {
      heldOnList(queryClient, agentId, app, {
        granted: false,
        givenByOwner: false,
      });
      await botAppsAgain(queryClient, agentId);
    },
    onSettled: () => inBackground(invalidateAppConnection(queryClient)),
  });
}

/** Dismiss a request without changing anything else. */
export function dismissAppAccessRequestMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (id: string): Promise<AppAccessRequest> =>
      accessRequestOf(
        await dismissAppAccessRequest(
          organizationId(),
          id,
          { "Idempotency-Key": idempotencyKey() },
          { fallback: "That request could not be dismissed." },
        ),
      ),
    // Off the inbox once the server has dismissed it, as an approval leaves it.
    onSuccess: (_dismissed, id) => withoutRequest(queryClient, id),
    onSettled: () => refresh(queryClient),
  });
}

/** The body naming the actions a press gives, or none: the server then gives the read-only ones. */
function actionsBody(actions: string[] | undefined) {
  return actions && actions.length > 0 ? { actions } : undefined;
}
