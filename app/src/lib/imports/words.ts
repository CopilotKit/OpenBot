import { formatDate, formatTime } from "@openbot/shared/time-text";
import type {
  AssistantImport,
  ImportApplyCount,
  ImportSummary,
} from "@/lib/api/generated/model";
import { fileSize } from "@/lib/bug-reports/attachments";

/**
 * WHAT AN IMPORT SAYS ABOUT ITSELF, in the words a person reads on the import screens.
 *
 * Every status and stage is the server's word, and a later OpenBot may add one: an unknown status
 * reads as importing, an unknown stage as "Importing", as the API asks.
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

function counted(count: number, one: string, many: string): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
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
 * What a finished import brought, in one line for the list: "12 new conversations, 3 updated, 2 new
 * Bots." What it left alone is not said. Nothing new or changed says that.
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
  const [first, ...rest] = parts;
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

/**
 * A failed import's error as a person reads it. The API says the error is a sentence a person
 * reads, but a server can still send its own validation output inside one, as when a Claude
 * export holds a message with no content: "A conversation's history couldn't be imported
 * ([{...}]). Try again." The sentence stays, the raw payload goes. An error that is only a
 * payload says nothing here, and the caller falls back to its own words.
 */
export function errorSaid(error: string | undefined): string | undefined {
  if (!error) return undefined;
  const said = error
    .replace(/\s*\((?:\[|\{)[\s\S]*?(?:\]|\})\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return said && !said.startsWith("[") && !said.startsWith("{")
    ? said
    : undefined;
}

/**
 * What a row in the list says of an import, whatever its status. `uploading` is this tab's own
 * upload of it, as a percentage, while that goes on.
 */
export function statusSaid(one: AssistantImport, uploading?: number): string {
  switch (one.status) {
    case "waiting-for-file":
    case "receiving":
      return uploading !== undefined
        ? `Uploading, ${uploading}%`
        : `Stopped at ${receivedPercent(one)}%. Add the same file again to carry on.`;
    case "ready":
      return "Starting";
    case "imported":
      return one.summary ? importedLine(one.summary) : "Imported.";
    case "failed":
      return (
        errorSaid(one.error) ??
        "It stopped. Try again to carry on from there."
      );
    default:
      return progressSaid(one);
  }
}

/**
 * The sources only OpenBot Desktop sends: it reads those coding tools' folders on the person's
 * computer and keeps them in step, so nobody picked a file (Settings, Computer, Coding agents).
 */
const KEPT_IN_STEP_BY_DESKTOP = new Set(["claude-code", "codex", "cursor"]);

/**
 * The line under an import's title. A file the person added says its name, size and day; a sync
 * from OpenBot Desktop says Desktop kept the tool in step, and when, and never names the upload
 * Desktop made.
 */
export function importDescription(
  one: Pick<
    AssistantImport,
    "source" | "sourceName" | "fileName" | "sizeBytes" | "createdAt"
  >,
  now: Date = new Date(),
): string {
  const day = importDate(one.createdAt, now);
  if (one.source && KEPT_IN_STEP_BY_DESKTOP.has(one.source)) {
    const time = formatTime(one.createdAt, {
      hour: "numeric",
      minute: "2-digit",
    });
    return `OpenBot Desktop kept ${one.sourceName ?? "a coding tool"} in step on ${day} at ${time}.`;
  }
  return one.fileName
    ? `You added ${one.fileName} (${fileSize(one.sizeBytes)}) on ${day}.`
    : `You added this file on ${day}.`;
}

/** "Dec 8", or "Dec 8, 2025" for another year: when an import was made. */
export function importDate(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  return formatDate(date, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}
