import { queryOptions } from "@tanstack/react-query";
import { invokeDesktop } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";

/**
 * Settings → Computer → Coding agents: Claude Code, Codex and Cursor kept in step with OpenBot, read
 * from OpenBot Desktop rather than the server. The desktop app reads those tools' folders on this
 * computer, on a schedule, and sends what changed through the import API; the page only shows its
 * settings and switches them (`desktop_agent_sync.rs`).
 *
 * In a plain browser there is no desktop app, and nothing here is asked.
 */

/** A coding agent, as the desktop app reports it. Never a path, a file or a key. */
export type AgentSyncSource = {
  /** The import API's source: "claude-code", "codex" or "cursor". */
  id: string;
  /** As a person reads it: "Claude Code". */
  name: string;
  /** The tool is on this computer (its folder is there). Nothing of it is read until `on`. */
  found: boolean;
  /** The person turned it on. */
  on: boolean;
  /** Conversations from the last {@link AgentSync.windowDays} days come over. */
  conversations: boolean;
  /** Instructions, skills, memory and apps come over. */
  setup: boolean;
  /** A sync of it is running now. */
  syncing: boolean;
  /** When its last sync finished, in milliseconds since 1970; null before the first. */
  lastSyncedAt: number | null;
  /** Why its last sync didn't finish, in a sentence a person reads. */
  lastError: string | null;
  /** Conversations its last upload added or brought up to date. */
  lastConversations: number | null;
  /** Keys and tokens its last sync left on this computer. */
  lastSecretsDropped: number;
};

export type AgentSync = {
  sources: AgentSyncSource[];
  /** How often a source that is on is synced. */
  everyMinutes: number;
  /** How far back conversations come from. */
  windowDays: number;
};

export const agentSyncKeys = {
  all: ["agent-sync"] as const,
};

/**
 * The coding agents' sync, asked only inside OpenBot Desktop. An older desktop app has no such
 * command and refuses it every time, so a refusal is not retried: the screen says this app can't.
 * Read again every few seconds while a sync runs, so its row says when it is done.
 */
export function agentSyncQueryOptions() {
  return queryOptions({
    queryKey: agentSyncKeys.all,
    // no request: OpenBot Desktop's own state, asked of the app, not of a server.
    queryFn: (): Promise<AgentSync> => invokeDesktop("agent_sync"),
    /*
     * Answered on this computer, so it never waits for the network, as every other desktop command's
     * read (the `desktop` keys, lib/desktop/connection-lost.ts). It waited: offline, or with OpenBot
     * out of reach, Coding agents went missing from Settings without a word.
     */
    networkMode: "always",
    enabled: desktopShell() !== null,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.sources.some((source) => source.syncing)
        ? 3_000
        : 60_000,
  });
}

/** The row's summary on Settings → Computer: which tools are kept in step. */
export function agentSyncSummary(sync: AgentSync | undefined): string {
  if (!sync) return "Bring your history and setup from coding agents.";
  const on = sync.sources.filter((source) => source.on);
  if (on.length === 0) {
    const found = sync.sources.filter((source) => source.found);
    return found.length === 0
      ? "No coding agents found on this computer."
      : `Off. ${listNames(found.map((source) => source.name))} found on this computer.`;
  }
  return `${listNames(on.map((source) => source.name))} kept in step.`;
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
