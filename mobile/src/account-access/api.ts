/**
 * Account access's reads and writes, through the client generated from the spec: the same operations the web app's
 * Where you're signed in, API keys and Vault call (listSessions, deleteSession, listApiKeys, deleteApiKey,
 * listSavedLogins). The phone's one query cache holds each list, under keys of its own, so the Account access list and
 * the screen it opens share one copy and one read.
 *
 * Never a key itself: the phone makes no key (the API shows one only once, at creation), so no secret passes through
 * here, its cache or its logs.
 */
import { everyPage, ME, ORGANIZATION_ID } from "../api";
import { deleteApiKey, listApiKeys } from "../api/generated/api-keys/api-keys";
import type { ApiKey, Session } from "../api/generated/model";
import { listSavedLogins } from "../api/generated/saved-logins/saved-logins";
import {
  deleteSession,
  listSessions,
} from "../api/generated/sessions/sessions";
import { queryClient } from "../query-client";
import {
  type AccessList,
  API_KEY_NOT_FOUND,
  accessList,
  alreadyGone,
  currentFirst,
  SESSION_NOT_FOUND,
} from "./model";

export const accessKeys = {
  sessions: ["accountAccess", "sessions"] as const,
  apiKeys: ["accountAccess", "apiKeys"] as const,
  vault: ["accountAccess", "vault"] as const,
};

/** Every page of where the person is signed in, this phone first, or the API's reason there is no list. */
export function loadSessions(): Promise<AccessList<Session>> {
  return accessList(async () =>
    currentFirst(
      await everyPage(
        (page) => listSessions(ORGANIZATION_ID, ME, page),
        (page) => page.sessions,
      ),
    ),
  );
}

/** Every page of the person's API keys, newest first, or the API's reason there is no list. */
export function loadApiKeys(): Promise<AccessList<ApiKey>> {
  return accessList(() =>
    everyPage(
      (page) => listApiKeys(ORGANIZATION_ID, ME, page),
      (page) => page.apiKeys,
    ),
  );
}

/** How many website logins the person keeps in their Vault, for its row: the Vault screen's own read. */
export async function loadVaultCount(): Promise<number> {
  const logins = await everyPage(
    (page) => listSavedLogins(ORGANIZATION_ID, ME, page),
    (page) => page.savedLogins,
  );
  return logins.length;
}

export const accessQueries = {
  sessions: () => ({ queryKey: accessKeys.sessions, queryFn: loadSessions }),
  apiKeys: () => ({ queryKey: accessKeys.apiKeys, queryFn: loadApiKeys }),
  vault: () => ({ queryKey: accessKeys.vault, queryFn: loadVaultCount }),
};

/** The listed sessions without the ones the server ended: out of the list once ended, and not before. */
function withoutSessions(ended: readonly string[]) {
  queryClient.setQueryData<AccessList<Session>>(accessKeys.sessions, (list) =>
    list?.state === "ready"
      ? {
          ...list,
          items: list.items.filter((session) => !ended.includes(session.id)),
        }
      : list,
  );
}

/** End one session; one that has already ended counts as ended. */
async function endSession(sessionId: string): Promise<void> {
  try {
    await deleteSession(ORGANIZATION_ID, ME, sessionId);
  } catch (error) {
    if (alreadyGone(error, SESSION_NOT_FOUND)) return;
    throw error;
  }
}

/**
 * Sign one other browser or device out, then read the list again. Never this phone: Account's own Sign out does that,
 * and also clears what the phone keeps, as on the web app.
 */
export async function signOutSession(sessionId: string): Promise<void> {
  try {
    await endSession(sessionId);
    withoutSessions([sessionId]);
  } finally {
    await queryClient.invalidateQueries({ queryKey: accessKeys.sessions });
  }
}

/**
 * Sign every other browser and device out, keeping this phone, as the web app does: the API ends one session at a
 * time, so each is ended; the ones that ended leave the list either way, and any that failed is said.
 */
export async function signOutOtherSessions(
  sessionIds: readonly string[],
): Promise<void> {
  const ended: string[] = [];
  try {
    const results = await Promise.allSettled(
      sessionIds.map(async (sessionId) => {
        await endSession(sessionId);
        ended.push(sessionId);
      }),
    );
    withoutSessions(ended);
    const failed = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failed) throw failed.reason;
  } finally {
    await queryClient.invalidateQueries({ queryKey: accessKeys.sessions });
  }
}

/** Revoke one key, then read the list again; one already revoked counts as revoked. */
export async function revokeApiKey(apiKeyId: string): Promise<void> {
  try {
    await deleteApiKey(ORGANIZATION_ID, ME, apiKeyId);
  } catch (error) {
    if (!alreadyGone(error, API_KEY_NOT_FOUND)) throw error;
  }
  queryClient.setQueryData<AccessList<ApiKey>>(accessKeys.apiKeys, (list) =>
    list?.state === "ready"
      ? { ...list, items: list.items.filter((key) => key.id !== apiKeyId) }
      : list,
  );
  await queryClient.invalidateQueries({ queryKey: accessKeys.apiKeys });
}
