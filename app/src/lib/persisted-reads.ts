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
  persistQueryClientSave,
} from "@tanstack/react-query-persist-client";
import { agentKeys } from "@/lib/agents/queries";
import { appKeys } from "@/lib/apps/queries";
import {
  channelKeys,
  newestRosterRows,
  type RosterCache,
} from "@/lib/channels/queries";
import {
  restoreKeptTranscripts,
  stopKeepingTranscripts,
  topConversationsAre,
} from "@/lib/copilot/kept-transcripts";
import { appVersion } from "@/lib/error-details";
import { keptReadsStore } from "@/lib/kept-reads-store";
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
 *
 * WRITTEN WHEN A KEPT LIST CHANGES, AND AT NO OTHER TIME, IN INDEXEDDB. Until 16 Dec 2026 this saved
 * through TanStack's `persistQueryClientSubscribe`, which saves on every change to any read in the
 * cache: the Computer's wheel polled each second, a task's progress, a streamed answer. So the whole
 * copy, a new timestamp in it, went to `localStorage` about once a second for as long as the app was
 * open. WebKit never checkpoints a `localStorage` value over 1 KB that is overwritten while the page
 * is open (lib/kept-reads-store.ts), and OpenBot Desktop 1.2.23 on Cloud grew
 * `localstorage.sqlite3-wal` to 12.75 GB overnight. Now a save follows only an answer to a kept read
 * that differs from the one saved (TanStack Query shares an equal answer's old object, so an unchanged
 * list is the same object), and the copy is kept in IndexedDB, where TanStack's docs put a large one.
 * Claude Desktop's own cache, rewritten whole on every change, wrote 68 GB in four idle hours on
 * Windows (github.com/anthropics/claude-code/issues/58799): how often, not only where, is the fix.
 *
 * AND THE PERSON'S RECENT CONVERSATIONS, the same way: kept beside these, one entry each, written
 * only when one changes and never while an answer streams in, put back for the same person, dropped
 * by the same release check and wiped by the same sign-out (lib/copilot/kept-transcripts.ts). Which
 * are recent follows the top of the conversation list, read here as it changes.
 */
const KEPT: readonly QueryKey[] = [
  modelKeys.catalogue,
  agentKeys.list(),
  appKeys.list(),
];
const KEPT_HASHES = new Set(KEPT.map((key) => hashKey(key)));
const CONVERSATIONS_HASH = hashKey(channelKeys.list());

/** How long a kept copy may be shown before it is dropped unread. */
export const PERSISTED_FOR_MS = 7 * 24 * 60 * 60_000;

/** Where this browser keeps a person's copy: one entry each. */
export const PERSISTED_READS_PREFIX = "openbot-reads:";

/** Whether a query is one whose answer is kept in this browser. */
export function persisted(query: Pick<Query, "queryKey">): boolean {
  return KEPT_HASHES.has(hashKey(query.queryKey));
}

/**
 * Copies a release before 16 Dec 2026 kept in `localStorage`, under the same keys: removed once, so
 * the large values leave the database WebKit can't checkpoint. Never throws.
 */
function forgetLocalCopies(): void {
  try {
    if (typeof window === "undefined") return;
    const store = localStore();
    for (let index = store.length - 1; index >= 0; index -= 1) {
      const key = store.key(index);
      if (key?.startsWith(PERSISTED_READS_PREFIX)) store.removeItem(key);
    }
  } catch {
    // Storage refused: there is nothing kept there.
  }
}

/** Whose copy is in the cache, the restore of it, and how to stop saving it. */
let restored:
  | { person: string; done: Promise<void>; stop: () => void }
  | undefined;

/**
 * Put `person`'s kept reads back in the cache, then save them each time one changes. Once per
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
  if (typeof window === "undefined") return Promise.resolve();
  forgetLocalCopies();
  /*
   * Writes stop the moment saving stops: the persister saves at most once a second, and a save
   * still waiting when the person signs out would otherwise write their copy back after it was
   * forgotten.
   */
  let saving = true;
  let unsubscribe: (() => void) | undefined;
  const done = Promise.all([
    restore(queryClient, person, () => saving).then((stop) => {
      if (saving) unsubscribe = stop;
      else stop();
    }),
    // Only the list of what is kept: each conversation's copy is read as it opens.
    restoreKeptTranscripts({
      person,
      prefix: PERSISTED_READS_PREFIX,
      buster: appVersion() ?? "",
    }),
  ]).then(() => undefined);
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

/** Read `person`'s copy into the cache, then save it when a kept list changes. Gives how to stop. */
async function restore(
  queryClient: QueryClient,
  person: string,
  saving: () => boolean,
): Promise<() => void> {
  const persister = createAsyncStoragePersister({
    storage: {
      getItem: (key) => keptReadsStore.getItem(key),
      setItem: async (key, value) => {
        if (saving()) await keptReadsStore.setItem(key, value);
      },
      removeItem: (key) => keptReadsStore.removeItem(key),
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
  /*
   * The answer each kept read had when it was last saved, or put back. TanStack Query hands an answer
   * equal to the last one back as the same object (`structuralSharing`), so a list read again and
   * unchanged is not saved again.
   */
  const saved = new Map<string, unknown>();
  const cache = queryClient.getQueryCache();
  for (const query of cache.getAll())
    if (persisted(query) && query.state.status === "success")
      saved.set(query.queryHash, query.state.data);
  /** The conversation list last seen, so the top of it is looked at only when it changed. */
  let listed: unknown;
  return cache.subscribe((event) => {
    const { query } = event;
    if (
      event.type === "updated" &&
      query.state.status === "success" &&
      query.state.data !== listed &&
      hashKey(query.queryKey) === CONVERSATIONS_HASH
    ) {
      listed = query.state.data;
      // Which conversations are recent follows the top of the person's list (kept-transcripts.ts).
      const rows = newestRosterRows(query.state.data as RosterCache);
      if (rows.length > 0)
        topConversationsAre(rows.map((row) => row.threadId));
      return;
    }
    if (!persisted(query)) return;
    if (event.type === "removed") {
      if (!saved.delete(query.queryHash)) return;
    } else {
      if (query.state.status !== "success") return;
      if (saved.get(query.queryHash) === query.state.data) return;
      saved.set(query.queryHash, query.state.data);
    }
    void persistQueryClientSave({
      ...options,
      dehydrateOptions: {
        shouldDehydrateQuery: (one) =>
          one.state.status === "success" && persisted(one),
        shouldDehydrateMutation: () => false,
      },
    }).catch(() => undefined);
  });
}

/**
 * Forget every person's kept reads in this browser, and stop saving: signing out leaves nothing of
 * theirs behind for whoever signs in next. Resolves once the copy is gone: IndexedDB clears in a
 * transaction of its own, and a page that leaves before it commits drops it (Chromium does), so
 * signing out waits on it before the page moves on, for at most `FORGET_WAIT_MS`: a browser whose
 * storage never answers never holds the sign-out up. Never rejects.
 */
export function forgetPersistedReads(): Promise<void> {
  restored?.stop();
  restored = undefined;
  // And their conversations: nothing more of them is written, and the clear below takes the copies.
  stopKeepingTranscripts();
  forgetLocalCopies();
  return Promise.race([
    keptReadsStore.clear(),
    new Promise<void>((resolve) => setTimeout(resolve, FORGET_WAIT_MS)),
  ]);
}

/** The longest signing out waits on this browser's storage to forget the kept copy. */
const FORGET_WAIT_MS = 2_000;
