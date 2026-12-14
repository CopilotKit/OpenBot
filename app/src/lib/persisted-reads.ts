import { localStore } from "@openbot/shared/browser-storage";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import {
  hashKey,
  type Query,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import {
  persistQueryClientRestore,
  persistQueryClientSubscribe,
} from "@tanstack/react-query-persist-client";
import { agentKeys } from "@/lib/agents/queries";
import { appKeys } from "@/lib/apps/queries";
import { appVersion } from "@/lib/error-details";
import { modelKeys } from "@/lib/models/queries";

/**
 * THE LAST LISTS THIS BROWSER SAW, SHOWN AT ONCE. The model picker, the Bots and the apps change
 * rarely, and every screen that draws them waited on the server before it drew anything: on a slow
 * answer the composer stood there for seconds without its model picker, and a person was left
 * unsure whether to send. Cursor keeps its model list cached and pulls it again on refresh
 * (forum.cursor.com/t/missing-multiple-new-models-on-model-lists/165115), and Open WebUI and
 * LibreChat cache theirs because an uncached list takes seconds to load.
 *
 * So these reads are kept in this browser's storage, through TanStack Query's own persister
 * (tanstack.com/query/latest/docs/framework/react/plugins/persistQueryClient), and put back in the
 * cache as soon as the person is known. The first screen to show one draws it at once and reads it
 * again from the server, as it always did: the answer replaces it a moment later, and a model, Bot
 * or app added or removed meanwhile shows then.
 *
 * ONE PERSON'S OWN. Kept under the person's id and put back only for them, so on a shared computer
 * nobody else is ever shown another person's Bots or AI connections, and forgotten on sign-out
 * (`forgetPersistedReads`). Each answer keeps the organization it was read in (query-client.ts
 * `organizationScopedHash`), so another organization never draws it either.
 *
 * Only the reads named here are kept. A release's answers may change shape, so a copy written by
 * another release is dropped (`buster`), and so is one older than a week.
 */
const KEPT: readonly QueryKey[] = [
  modelKeys.catalogue,
  agentKeys.list(),
  appKeys.list(),
];
const KEPT_HASHES = new Set(KEPT.map((key) => hashKey(key)));

/** How long a kept copy may be shown before it is dropped unread. */
export const PERSISTED_FOR_MS = 7 * 24 * 60 * 60_000;

/** Where this browser keeps a person's copy: one entry each. */
export const PERSISTED_READS_PREFIX = "openbot-reads:";

/** Whether a query is one whose answer is kept in this browser. */
export function persisted(query: Pick<Query, "queryKey">): boolean {
  return KEPT_HASHES.has(hashKey(query.queryKey));
}

function storage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : localStore();
  } catch {
    // Storage refused (a private window, blocked site data): nothing is kept, everything works.
    return undefined;
  }
}

/** Whose copy is in the cache, the restore of it, and how to stop saving it. */
let restored:
  | { person: string; done: Promise<void>; stop: () => void }
  | undefined;

/**
 * Put `person`'s kept reads back in the cache, then keep saving them as they change. Once per
 * person: asked again for the same person (every page the signed-in gate opens), it waits on the
 * same restore; for somebody else, the first person's saving stops first. Never throws: a copy that
 * can't be read is dropped, and the screens read from the server as they always did.
 */
export function restorePersistedReads(
  queryClient: QueryClient,
  person: string,
): Promise<void> {
  if (restored?.person === person) return restored.done;
  restored?.stop();
  restored = undefined;
  const store = storage();
  if (!store) return Promise.resolve();
  /*
   * Writes stop the moment saving stops: the persister saves at most once a second, and a save
   * still waiting when the person signs out would otherwise write their copy back after it was
   * forgotten.
   */
  let saving = true;
  let unsubscribe: (() => void) | undefined;
  const done = restore(queryClient, person, store, () => saving).then(
    (stop) => {
      if (saving) unsubscribe = stop;
      else stop();
    },
  );
  restored = {
    person,
    done,
    stop: () => {
      saving = false;
      unsubscribe?.();
    },
  };
  return done;
}

/** Read `person`'s copy into the cache, then save it as it changes. Gives how to stop saving. */
async function restore(
  queryClient: QueryClient,
  person: string,
  store: Storage,
  saving: () => boolean,
): Promise<() => void> {
  const persister = createAsyncStoragePersister({
    storage: {
      getItem: (key) => store.getItem(key),
      setItem: (key, value) => {
        if (saving()) store.setItem(key, value);
      },
      removeItem: (key) => store.removeItem(key),
    },
    key: `${PERSISTED_READS_PREFIX}${person}`,
  });
  const options = {
    queryClient,
    persister,
    buster: appVersion() ?? "",
  };
  // A kept answer outlives the screen that drew it, for as long as its copy may be shown.
  for (const key of KEPT)
    queryClient.setQueryDefaults(key, { gcTime: PERSISTED_FOR_MS });
  await persistQueryClientRestore({
    ...options,
    maxAge: PERSISTED_FOR_MS,
  }).catch(() => undefined);
  /*
   * Drawn now, and read again by the first screen that shows it, however recently it was kept: a
   * copy kept a minute ago is still within its `staleTime`, and without this a page opened again
   * would not ask, where before it always did. TanStack's own per-query persister does the same by
   * default (`refetchOnRestore`).
   */
  void queryClient.invalidateQueries({
    predicate: (query) => persisted(query),
    refetchType: "none",
  });
  return persistQueryClientSubscribe({
    ...options,
    dehydrateOptions: {
      shouldDehydrateQuery: (query) =>
        query.state.status === "success" && persisted(query),
      shouldDehydrateMutation: () => false,
    },
  });
}

/**
 * Forget every person's kept reads in this browser, and stop saving: signing out leaves nothing of
 * theirs behind for whoever signs in next.
 */
export function forgetPersistedReads(): void {
  restored?.stop();
  restored = undefined;
  const store = storage();
  if (!store) return;
  try {
    for (let index = store.length - 1; index >= 0; index -= 1) {
      const key = store.key(index);
      if (key?.startsWith(PERSISTED_READS_PREFIX)) store.removeItem(key);
    }
  } catch {
    // Storage refused: there is nothing kept to forget.
  }
}
