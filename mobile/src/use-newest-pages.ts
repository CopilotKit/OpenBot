/**
 * A screen's long list, newest first, a page at a time (./newest-pages.ts): the newest page as it opens, older pages
 * as the person asks, the newest page alone read again when something says the list changed, and the person's own
 * changes written in (`patch`) rather than read again.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { type NewestLoad, NewestPages } from "./newest-pages";

export function useNewestPages<T>(load: NewestLoad<T>, enabled = true) {
  const client = useQueryClient();
  const key = JSON.stringify(load.queryKey);
  // One list for each key: another Bot's chats, or another search, starts over.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key says which list it is; `load` is made anew each render
  const store = useMemo(
    () => new NewestPages(client, load, enabled),
    [client, key],
  );
  useEffect(() => store.setEnabled(enabled), [store, enabled]);
  const view = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  return {
    // Turned off, a screen shows nothing of it, as when nobody is signed in.
    data: enabled ? view.items : undefined,
    error: enabled ? view.error : undefined,
    pending: view.pending,
    more: enabled && view.more,
    loadingMore: view.loadingMore,
    loadMore: store.loadMore,
    readNewest: store.readNewest,
    refresh: store.refresh,
    patch: store.patch,
  };
}
