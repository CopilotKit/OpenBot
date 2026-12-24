import type { HistorySync, HistorySyncSource } from "@/lib/import-sync/queries";
import {
  type AdminScreen,
  type ChangeView,
  changeViewOf,
} from "./admin-tool-results";

/**
 * What `manage_enterprise_history` answers with: where each enterprise history sync stands (a list
 * read), or a change made to one, which also carries what changed and who it reaches.
 *
 * Each sync is in the API's own shape (`ImportSync`), the one Admin, Enterprise history draws, so the
 * card says where a sync stands in the screen's own words. Everything the card draws is in it, so it
 * reads the same live and after a reload, and asks the server nothing more. Read tolerantly: a field
 * this app doesn't know is ignored, a sync missing what the card needs is left out, and an output
 * that isn't this tool's is not drawn as one.
 */

/** The sources, in the order Admin, Enterprise history lists them. */
export const HISTORY_SOURCES: readonly HistorySyncSource[] = [
  "claude-enterprise",
  "chatgpt-enterprise",
];

export type HistorySyncRow = HistorySync & { name: string };

export type HistorySyncResult = {
  action: string;
  organization: string;
  syncs: HistorySyncRow[];
  notConnected: HistorySyncSource[];
  /** The source a change was to. */
  source: HistorySyncSource | null;
  screens: AdminScreen[];
  /** Set for a change: what it did and who it reaches. */
  change?: ChangeView;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const isSource = (value: unknown): value is HistorySyncSource =>
  HISTORY_SOURCES.includes(value as HistorySyncSource);

function objectOf(value: unknown): Record<string, unknown> | undefined {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return undefined;
    }
  }
  return isObject(parsed) ? parsed : undefined;
}

function syncOf(row: unknown): HistorySyncRow | undefined {
  if (!isObject(row) || !isSource(row.source)) return undefined;
  if (typeof row.keyHint !== "string" || typeof row.connectedAt !== "string")
    return undefined;
  return {
    ...(row as unknown as HistorySync),
    state: row.state === "paused" ? "paused" : "active",
    running: row.running === true,
    name: typeof row.name === "string" ? row.name : row.source,
    nextSyncAt: typeof row.nextSyncAt === "string" ? row.nextSyncAt : null,
    lastSucceededAt:
      typeof row.lastSucceededAt === "string" ? row.lastSucceededAt : null,
    lastSync: isObject(row.lastSync)
      ? (row.lastSync as unknown as HistorySync["lastSync"])
      : null,
  };
}

/** The tool's result, or undefined when `value` isn't one. */
export function historySyncResultOf(
  value: unknown,
): HistorySyncResult | undefined {
  const parsed = objectOf(value);
  if (parsed?.kind !== "enterprise_history") return undefined;
  const change = changeViewOf(parsed);
  return {
    action: typeof parsed.action === "string" ? parsed.action : "",
    organization:
      typeof parsed.organization === "string" ? parsed.organization : "",
    syncs: Array.isArray(parsed.syncs)
      ? parsed.syncs.flatMap((row) => syncOf(row) ?? [])
      : [],
    notConnected: Array.isArray(parsed.notConnected)
      ? parsed.notConnected.filter(isSource)
      : [],
    source: isSource(parsed.source) ? parsed.source : null,
    screens: Array.isArray(parsed.screens)
      ? parsed.screens.filter(
          (one): one is AdminScreen =>
            isObject(one) &&
            typeof one.label === "string" &&
            typeof one.path === "string" &&
            one.path.startsWith("/"),
        )
      : [],
    ...(change ? { change } : {}),
  };
}
