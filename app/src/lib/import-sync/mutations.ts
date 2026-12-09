import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  connectImportSync,
  disconnectImportSync,
  pauseImportSync,
  resumeImportSync,
  runImportSync,
} from "@/lib/api/generated/enterprise-history-sync/enterprise-history-sync";
import type { ImportSyncInput } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import {
  type HistorySync,
  type HistorySyncSource,
  historySyncKeys,
} from "./queries";

const FALLBACK = "Couldn't change enterprise history. Try again.";

function invalidateHistorySyncs(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: historySyncKeys.all });
}

/**
 * Each write here names its source and the key of the press (`useOnePress().keyFor` on the screen):
 * the same press made again, before the screen has moved on from it, carries the same key, and the
 * server answers it as it answered the first.
 */
type Press = { source: HistorySyncSource; key: string };

/**
 * Connect a source, or give a connected one a new key. The server checks the key with Claude or
 * ChatGPT before it keeps it, and refuses with a sentence saying what is wrong.
 */
export function connectHistorySyncMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      source,
      input,
      key,
    }: Press & { input: ImportSyncInput }): Promise<HistorySync> =>
      connectImportSync(
        organizationId(),
        source,
        input,
        { "Idempotency-Key": key },
        { fallback: "Couldn't connect. Try again." },
      ),
    onSuccess: () => invalidateHistorySyncs(queryClient),
  });
}

export function pauseHistorySyncMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({ source, key }: Press): Promise<HistorySync> =>
      pauseImportSync(
        organizationId(),
        source,
        { "Idempotency-Key": key },
        { fallback: FALLBACK },
      ),
    onSuccess: () => invalidateHistorySyncs(queryClient),
  });
}

export function resumeHistorySyncMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({ source, key }: Press): Promise<HistorySync> =>
      resumeImportSync(
        organizationId(),
        source,
        { "Idempotency-Key": key },
        { fallback: FALLBACK },
      ),
    onSuccess: () => invalidateHistorySyncs(queryClient),
  });
}

/** Sync now: the server starts it within a minute, and the screen asks again until it is done. */
export function runHistorySyncMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({ source, key }: Press): Promise<HistorySync> =>
      runImportSync(
        organizationId(),
        source,
        { "Idempotency-Key": key },
        { fallback: "Couldn't start a sync. Try again." },
      ),
    onSuccess: () => invalidateHistorySyncs(queryClient),
  });
}

/** Stop syncing and delete the key. What was already brought stays with each person. */
export function disconnectHistorySyncMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async ({ source, key }: Press): Promise<void> => {
      await disconnectImportSync(
        organizationId(),
        source,
        { "Idempotency-Key": key },
        { fallback: "Couldn't disconnect. Try again." },
      );
    },
    onSuccess: () => invalidateHistorySyncs(queryClient),
  });
}
