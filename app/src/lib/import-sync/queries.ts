import { queryOptions } from "@tanstack/react-query";
import {
  getImportSync,
  listImportSyncs,
} from "@/lib/api/generated/enterprise-history-sync/enterprise-history-sync";
import type { ImportSync } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";

/**
 * An organization's Claude Enterprise or ChatGPT Enterprise history, kept in step every hour.
 *
 * The answer is the spec's own (`ImportSync`): the key is never in it, only its last four
 * characters (`keyHint`). Only an admin of the organization reads it.
 */
export type HistorySync = ImportSync;

/** The sources OpenBot can sync, in the order the screen lists them. */
export const HISTORY_SYNC_SOURCES = [
  "claude-enterprise",
  "chatgpt-enterprise",
] as const;
export type HistorySyncSource = (typeof HISTORY_SYNC_SOURCES)[number];

export function isHistorySyncSource(value: string): value is HistorySyncSource {
  return (HISTORY_SYNC_SOURCES as readonly string[]).includes(value);
}

export const historySyncKeys = {
  all: ["import-syncs"] as const,
  list: () => ["import-syncs", "list"] as const,
  detail: (source: HistorySyncSource) =>
    ["import-syncs", "detail", source] as const,
};

/** Asked again this often while a sync runs or is about to, so the counts arrive without a press. */
const WHILE_RUNNING_MS = 3_000;
/** And this often otherwise, so the next hourly sync shows up on an open screen. */
const WHILE_IDLE_MS = 60_000;
/**
 * How long a sync that is due but not yet running is followed closely. The server starts it the
 * moment it is due, so past this something is holding it up, and the screen goes back to the idle
 * pace rather than asking every few seconds for as long as it stays open.
 */
const DUE_FOLLOWED_MS = 5 * 60_000;

/**
 * Whether a sync is running, or due and about to start: just connected, or asked to sync now. Its
 * result then arrives on the open screen as a running one's does. Following only `running` missed
 * the first sync after Connect: the answer to Connect comes before the run starts, so the screen
 * read "Not yet" until it was reloaded.
 */
export function historySyncBusy(
  sync: HistorySync | null | undefined,
  now = Date.now(),
) {
  if (!sync) return false;
  if (sync.running) return true;
  if (sync.state !== "active" || !sync.nextSyncAt) return false;
  const due = Date.parse(sync.nextSyncAt);
  return due <= now && now - due < DUE_FOLLOWED_MS;
}

export function historySyncRefetchMs(sync: HistorySync | null | undefined) {
  return historySyncBusy(sync) ? WHILE_RUNNING_MS : WHILE_IDLE_MS;
}

/** Every connected sync. A source that isn't connected isn't listed. */
export function historySyncListQueryOptions() {
  return queryOptions({
    queryKey: historySyncKeys.list(),
    queryFn: async ({ signal }): Promise<HistorySync[]> => {
      const syncs: HistorySync[] = [];
      let cursor: string | undefined;
      do {
        const page = await listImportSyncs(
          organizationId(),
          { cursor },
          { signal, fallback: "Couldn't load enterprise history." },
        );
        syncs.push(...page.syncs);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return syncs;
    },
    refetchInterval: (query) =>
      query.state.data?.some((sync) => historySyncBusy(sync))
        ? WHILE_RUNNING_MS
        : WHILE_IDLE_MS,
  });
}

/** One source's sync, or null when it isn't connected (the server's IMPORT_SYNC_NOT_FOUND). */
export function historySyncQueryOptions(source: HistorySyncSource) {
  return queryOptions({
    queryKey: historySyncKeys.detail(source),
    queryFn: async ({ signal }): Promise<HistorySync | null> => {
      try {
        return await getImportSync(organizationId(), source, {
          signal,
          fallback: "Couldn't load this sync.",
        });
      } catch (error) {
        if (
          error instanceof ClientError &&
          error.status === 404 &&
          error.code === "IMPORT_SYNC_NOT_FOUND"
        )
          return null;
        throw error;
      }
    },
    refetchInterval: (query) => historySyncRefetchMs(query.state.data),
  });
}
