import type {
  AssistantImport,
  ImportApplyCount,
  ImportSummary,
} from "../api/generated/model";

/**
 * WHAT AN IMPORT SAYS ABOUT ITSELF, in the words a person reads on the phone's Import screens. The web app's import
 * screens say the same (app/src/lib/imports/words.ts), and tests/import-words.test.ts holds the two to the same
 * answers.
 *
 * Every status and stage is the server's word, and a later OpenBot may add one: an unknown status reads as importing,
 * an unknown stage as "Importing", as the API asks.
 */

/** The kinds a summary counts, in the order the server brings them in, with their names. */
export const SUMMARY_KINDS = [
  { key: "conversations", one: "conversation", many: "conversations" },
  { key: "bots", one: "Bot", many: "Bots" },
  { key: "routines", one: "routine", many: "routines" },
  { key: "skills", one: "skill", many: "skills" },
  { key: "memories", one: "memory", many: "memories" },
  { key: "apps", one: "app", many: "apps" },
] as const satisfies readonly {
  key: keyof ImportSummary;
  one: string;
  many: string;
}[];

export type SummaryKind = (typeof SUMMARY_KINDS)[number]["key"];

/** Each kind's row name on a finished import, as the web app's result names them. */
export const KIND_TITLES: Record<SummaryKind, string> = {
  conversations: "Conversations",
  bots: "Bots",
  routines: "Routines",
  skills: "Skills",
  memories: "Memories",
  apps: "Connectors",
};

/** The statuses an import ends in. Every other one, known or not, is still on its way. */
const SETTLED = new Set(["imported", "failed"]);

/** The statuses an import still takes parts in. */
export const TAKING_PARTS = new Set(["waiting-for-file", "receiving", "ready"]);

/** Whether an import is still going: uploading, waiting to start, or being brought in. */
export function isRunning(one: Pick<AssistantImport, "status">): boolean {
  return !SETTLED.has(one.status);
}

function counted(count: number, one: string, many: string): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

/** A file's size the way a person reads it: "820 KB", "2.4 MB". */
export function fileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** Where an import came from, as a person reads it, or "Import" before the server knows. */
export function importTitle(one: Pick<AssistantImport, "sourceName">): string {
  return one.sourceName ? `From ${one.sourceName}` : "Import";
}

/** One kind's counts, for its row: "12 new, 3 updated, 40 unchanged", or "None". */
export function countSaid(count: ImportApplyCount): string {
  const parts = [
    count.added > 0 ? `${count.added.toLocaleString()} new` : null,
    count.updated > 0 ? `${count.updated.toLocaleString()} updated` : null,
    count.unchanged > 0
      ? `${count.unchanged.toLocaleString()} unchanged`
      : null,
    count.skipped > 0 ? `${count.skipped.toLocaleString()} skipped` : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(", ") : "None";
}

/**
 * The kinds a finished import's result lists: conversations always, and every other kind it had any of. What came in
 * is the server's count, never a guess.
 */
export function summaryKinds(summary: ImportSummary) {
  return SUMMARY_KINDS.filter((kind) => {
    const count = summary[kind.key];
    return (
      kind.key === "conversations" ||
      count.added + count.updated + count.unchanged + count.skipped > 0
    );
  });
}

/**
 * What a finished import brought, in one line: "12 new conversations, 3 updated, 2 new Bots." What it left alone is
 * not said. Nothing new or changed says that.
 */
export function importedLine(summary: ImportSummary): string {
  const parts: string[] = [];
  for (const kind of SUMMARY_KINDS) {
    const count = summary[kind.key];
    if (count.added > 0)
      parts.push(
        `${counted(count.added, `new ${kind.one}`, `new ${kind.many}`)}`,
      );
    if (count.updated > 0)
      parts.push(
        count.added > 0
          ? `${count.updated.toLocaleString()} updated`
          : counted(
              count.updated,
              `${kind.one} updated`,
              `${kind.many} updated`,
            ),
      );
  }
  if (summary.instructions === "added") parts.push("your custom instructions");
  if (parts.length === 0) return "Nothing new since your last import.";
  const [first = "", ...rest] = parts;
  const line = [first.charAt(0).toUpperCase() + first.slice(1), ...rest].join(
    ", ",
  );
  return `${line}.`;
}

const STAGE_SAID: Record<string, string> = {
  skills: "Bringing in skills",
  apps: "Bringing in connectors",
  bots: "Bringing in Bots",
  memories: "Bringing in memory",
  conversations: "Bringing in conversations",
};

/** How far an import has got while the server brings it in: "Bringing in conversations, 120 of 400". */
export function progressSaid(one: Pick<AssistantImport, "progress">): string {
  const progress = one.progress;
  if (!progress) return "Importing";
  const stage = STAGE_SAID[progress.stage] ?? "Importing";
  if (progress.stage !== "conversations") return stage;
  return progress.conversationsTotal
    ? `${stage}, ${progress.conversations.toLocaleString()} of ${progress.conversationsTotal.toLocaleString()}`
    : `${stage}, ${progress.conversations.toLocaleString()} so far`;
}

/** How much of the conversations are in, 0 to 100, while the server brings them in; null before it knows. */
export function progressPercent(
  one: Pick<AssistantImport, "progress">,
): number | null {
  const progress = one.progress;
  if (progress?.stage !== "conversations" || !progress.conversationsTotal)
    return null;
  return Math.min(
    100,
    Math.round((progress.conversations / progress.conversationsTotal) * 100),
  );
}

/** How much of the file the server has, 0 to 100, from the parts that arrived. */
export function receivedPercent(
  one: Pick<AssistantImport, "receivedParts" | "partCount">,
): number {
  return Math.round((one.receivedParts.length / one.partCount) * 100);
}

/** What a row says of an import, whatever its status. */
export function statusSaid(one: AssistantImport): string {
  switch (one.status) {
    case "waiting-for-file":
    case "receiving":
      return `Stopped at ${receivedPercent(one)}%. Add the same file again to carry on.`;
    case "ready":
      return "Starting";
    case "imported":
      return one.summary ? importedLine(one.summary) : "Imported.";
    case "failed":
      return one.error ?? "It stopped. Try again to carry on from there.";
    default:
      return progressSaid(one);
  }
}

/** "every 30 days", "every day": how often the reminder comes, as the web app's Reminder says it. */
export function reminderEvery(days: number): string {
  return days === 1 ? "every day" : `every ${days} days`;
}

/**
 * The line under Remind me to import again, short as the design's phone row draws it: "Every 30 days" while it is on,
 * and the web app's words for off.
 */
export function reminderSaid(reminder: {
  enabled: boolean;
  everyDays: number;
}): string {
  if (!reminder.enabled) return "OpenBot doesn't remind you.";
  const every = reminderEvery(reminder.everyDays);
  return every.charAt(0).toUpperCase() + every.slice(1);
}
