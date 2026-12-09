import type { ImportSyncCounts } from "@/lib/api/generated/model";
import { relativeTime } from "@/lib/relative-time";
import type { HistorySync, HistorySyncSource } from "./queries";

/** Admin's page for enterprise history, and what the Admin overview says it is for. */
export const HISTORY_SYNC_TITLE = "Enterprise history";
export const HISTORY_SYNC_SENTENCE =
  "Bring in everyone's Claude Enterprise or ChatGPT Enterprise conversations, and keep them up to date every hour.";

/** Said wherever a source is connected: who sees what, and who is left out. */
export const WHO_SEES_WHAT =
  "OpenBot matches each member to the person here with the same verified email, and each person sees only their own conversations. Members without an OpenBot account are skipped until they join.";

export type SourceWords = {
  name: string;
  /** The vendor mark beside the name (`shared/marks`). ChatGPT uses OpenAI's. */
  mark: string;
  /** What a sync brings, on the source's own page. */
  brings: string;
  keyLabel: string;
  keyHelp: string;
  /** ChatGPT only: the workspace the key reads. */
  workspace?: { label: string; help: string };
};

export const SOURCE_WORDS: Record<HistorySyncSource, SourceWords> = {
  "claude-enterprise": {
    name: "Claude Enterprise",
    mark: "claude",
    brings:
      "Brings each member's Claude conversations and projects into OpenBot, and keeps them up to date every hour. Projects become Bots.",
    keyLabel: "Compliance access key",
    keyHelp:
      "The Primary Owner of your Claude organization creates one in Claude's admin settings, under Compliance.",
  },
  "chatgpt-enterprise": {
    name: "ChatGPT Enterprise",
    mark: "openai",
    brings:
      "Brings each member's ChatGPT conversations into OpenBot, and keeps them up to date every hour. The first sync goes back 30 days.",
    keyLabel: "Compliance API key",
    keyHelp: "Create one for your workspace in the ChatGPT admin console.",
    workspace: {
      label: "Workspace ID",
      help: "Find it in the ChatGPT admin console, under Workspace settings.",
    },
  },
};

/** The workspace ID the server takes: letters, digits, `_` and `-`. */
export const WORKSPACE_ID = /^[A-Za-z0-9_-]+$/;

/** The one line a source's row says about where it stands. */
export function syncSummary(sync: HistorySync | undefined, now = new Date()) {
  if (!sync) return "Not connected";
  if (sync.running) return "Syncing now";
  if (sync.state === "paused") return "Paused";
  if (
    sync.lastSync?.outcome !== undefined &&
    sync.lastSync.outcome !== "succeeded"
  )
    return `Last sync failed ${relativeTime(sync.lastSync.finishedAt, now)}`;
  if (sync.lastSucceededAt)
    return `Synced ${relativeTime(sync.lastSucceededAt, now)}`;
  return "Waiting for the first sync";
}

/**
 * What the "Sync every hour" switch says about the schedule. While a sync runs it says so, and that
 * the next one comes an hour after it ends, rather than a time: the time read during a run said
 * "in 30 minutes" and then jumped to "in 1 hour" when the run ended.
 */
export function scheduleSentence(sync: HistorySync, now = new Date()) {
  if (sync.state === "paused")
    return "Paused. Nothing is brought in until you turn it back on.";
  if (sync.running)
    return "Syncing now. The next sync starts an hour after this one ends.";
  if (sync.nextSyncAt)
    return `The next sync starts ${relativeTime(sync.nextSyncAt, now)}.`;
  return "New and changed conversations come in every hour.";
}

const numbers = new Intl.NumberFormat();

/** A count as the person's locale writes it: 1,284. */
export function countText(count: number) {
  return numbers.format(count);
}

function plural(count: number, one: string, many: string) {
  return `${countText(count)} ${count === 1 ? one : many}`;
}

/** What one sync brought, in a sentence. */
export function countsSentence(counts: ImportSyncCounts) {
  const changed = counts.conversationsAdded + counts.conversationsUpdated;
  if (changed === 0 && counts.botsAdded + counts.botsUpdated === 0)
    return "Nothing new since the sync before.";
  return `${plural(counts.conversationsAdded, "new conversation", "new conversations")} and ${plural(counts.conversationsUpdated, "updated one", "updated ones")}, for ${plural(counts.people, "person", "people")}.`;
}
