/**
 * WHAT AN APPROVAL SHOWS UNDER ITS QUESTION, IN EVERY APP: the one rule for the lines a request of each kind shows.
 * The web app's card, its decision dock and OpenBot Mobile's cards (the dock, a chat, a shared conversation, Tasks)
 * all draw from `approvalBodyOf`, so no surface leaves out what another shows.
 *
 * FOUND IN THE PHONE PARITY LIST (2 Jan 2027): a Bot's group reply that carries a file waits on its owner's "share
 * private information". The web's card showed the file; the phone's showed only the words, so the person allowed a
 * file they never saw. The phone's card was a hand copy of the web's, and every field the web added after the copy
 * was written never reached it: a share's files, the message an edit replaces, a change's rows and who it reaches in
 * the dock, the screenshots in the dock. Lifted here from the web's card (app/src/components/approvals/
 * approval-body.tsx and the parts it drew from), so the phone's copy is generated (scripts/generate-mobile-shared.ts)
 * and never kept by hand.
 */
import { fileWords } from "./file-words";
import { withoutTitle } from "./title-once";
import {
  actionSummary,
  approvalDetails,
  approvalItemOf,
  approvalPhrase,
  isAppToolAction,
  shareWords,
} from "./tool-name";

/** An approval's action, as much as its body reads: the approvals API's and the requests API's alike. */
export type ApprovalBodyAction = {
  toolRef: string;
  scope: string;
  args?: unknown;
  target?: unknown;
  /** The screenshots it sends: an app's action leaves out the lines that only name them. */
  pictures?: readonly { id: string }[];
};

/** A labelled line: "To: sam@example.test". */
export type ApprovalLine = { label: string; value: string };

/** One row of a change, as the server words it. */
export type SettingsChangeRow = {
  /** The setting's name on its screen, e.g. "Standing instructions". */
  label: string;
  /** The value before, in words. Null when it wasn't set. */
  before: string | null;
  /** The value after, in words. Null when it's cleared. */
  after: string | null;
};

/** How one person is affected by a change, each with the word its badge says. */
export const AFFECTED_EFFECTS = {
  gains: "Gains",
  loses: "Loses",
  changes: "Changes",
  joins: "Joins",
  leaves: "Leaves",
} as const;
export type SettingsAffectedEffect = keyof typeof AFFECTED_EFFECTS;

/** Who a change reaches: a sentence, how many in all, and up to 12 of them by name. */
export type SettingsAffected = {
  summary: string;
  count: number;
  people: { name: string; email: string; effect?: SettingsAffectedEffect }[];
};

/**
 * A change, as a write's output and the approval card carry it. `changes` is the change in words;
 * without it the card lists the top-level values of `before` and `after` that differ.
 */
export type SettingsChange = {
  summary: string;
  before?: unknown;
  after?: unknown;
  changes?: SettingsChangeRow[];
  affected?: string | SettingsAffected;
  /**
   * Which way a change to a security control moves protection, and why, for the tool's own approval
   * body to lead with (the governance tools). Carried as the server sent it.
   */
  protection?: unknown;
};

/** A file a share would send, as the server names it on the request (`args.files`), with its words. */
export type ApprovalFile = {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  /** What its card says under its name: "CSV · 96 bytes". */
  said: string;
};

/**
 * What an approval shows under its question, by kind:
 * - `change`: a change to OpenBot's settings, its summary (never the title again), each setting before and after,
 *   and who it reaches. `values` when the rows are values with nothing before them (a routine's Run now).
 * - `share`: what a share would send: which message it edits (`item`), its words, and the files it carries.
 * - `command`: the command a computer would run, whole.
 * - `action`: an app's action: where it goes and what it is called (`lines`), and the words it writes (`message`,
 *   a `preview` when it is the thing an id names rather than what is sent).
 * - `details`: anything else, as labelled lines. The web's Bot page and Needs you list them; its card and dock don't.
 * - `none`: nothing to show.
 */
export type ApprovalBodyShape =
  | {
      kind: "change";
      change: SettingsChange;
      rows: SettingsChangeRow[];
      values: boolean;
    }
  | {
      kind: "share";
      item: ApprovalLine[];
      text: string | undefined;
      forBot: boolean;
      files: ApprovalFile[];
    }
  | { kind: "command"; command: string }
  | {
      kind: "action";
      lines: ApprovalLine[];
      message: string | undefined;
      preview: boolean;
    }
  | { kind: "details"; lines: ApprovalLine[] }
  | { kind: "none" };

/** Running a routine now, whose rows are what the run does and where it posts. */
const RUN_ROUTINE_REF = "routines/run_routine";

/** Who a change reaches, as the server sent it, or undefined. */
function affectedOf(value: unknown): string | SettingsAffected | undefined {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return undefined;
  const { summary, count, people } = value as Record<string, unknown>;
  if (typeof summary !== "string") return undefined;
  const listed = Array.isArray(people)
    ? people.flatMap((person): SettingsAffected["people"] => {
        if (!person || typeof person !== "object") return [];
        const { name, email, effect } = person as Record<string, unknown>;
        if (typeof name !== "string") return [];
        return [
          {
            name,
            email: typeof email === "string" ? email : "",
            ...(typeof effect === "string" && effect in AFFECTED_EFFECTS
              ? { effect: effect as SettingsAffectedEffect }
              : {}),
          },
        ];
      })
    : [];
  return {
    summary,
    count: typeof count === "number" ? count : listed.length,
    people: listed,
  };
}

/** A change as the server sent it, or null when it isn't one. */
export function settingsChangeOf(value: unknown): SettingsChange | null {
  if (!value || typeof value !== "object") return null;
  const change = value as Record<string, unknown>;
  if (typeof change.summary !== "string") return null;
  const rows = Array.isArray(change.changes)
    ? change.changes.flatMap((row): SettingsChangeRow[] => {
        if (!row || typeof row !== "object") return [];
        const { label, before, after } = row as Record<string, unknown>;
        if (typeof label !== "string") return [];
        return [
          {
            label,
            before: typeof before === "string" ? before : null,
            after: typeof after === "string" ? after : null,
          },
        ];
      })
    : undefined;
  const affected = affectedOf(change.affected);
  return {
    summary: change.summary,
    before: change.before,
    after: change.after,
    ...(rows ? { changes: rows } : {}),
    ...(affected ? { affected } : {}),
    ...(change.protection !== undefined
      ? { protection: change.protection }
      : {}),
  };
}

/**
 * The change an approval would make, as every approval body draws it (the conversation's card, the
 * decision dock, Inbox, OpenBot Mobile): its summary never opens by saying the card's title again
 * (shared/title-once.ts). The stop-all card read "Stop 2 jobs in this conversation" over "Stop 2 jobs
 * in this conversation. What each finished stays done". Null when the approval makes no change.
 */
export function approvalChangeOf(action: {
  toolRef: string;
  scope: string;
  args?: unknown;
  target?: unknown;
}): SettingsChange | null {
  const change = settingsChangeOf(
    action.target && typeof action.target === "object"
      ? (action.target as { change?: unknown }).change
      : undefined,
  );
  if (!change) return null;
  return {
    ...change,
    summary: withoutTitle(approvalPhrase(action), change.summary),
  };
}

/** A key as a label: `standingInstructions` reads "Standing instructions". */
function labelOf(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A value in words. */
function inWords(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (typeof value === "string" || typeof value === "number")
    return String(value);
  if (Array.isArray(value))
    return value.length === 0 ? null : value.map(inWords).join(", ");
  return JSON.stringify(value);
}

/** The rows to draw: the server's words, or the top-level values that differ. */
export function changeRows(change: SettingsChange): SettingsChangeRow[] {
  if (change.changes && change.changes.length > 0) return change.changes;
  const before =
    change.before && typeof change.before === "object"
      ? (change.before as Record<string, unknown>)
      : {};
  const after =
    change.after && typeof change.after === "object"
      ? (change.after as Record<string, unknown>)
      : {};
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => inWords(before[key]) !== inWords(after[key]))
    .map((key) => ({
      label: labelOf(key),
      before: inWords(before[key]),
      after: inWords(after[key]),
    }));
}

/**
 * The command a computer's action would run, on the Bot's own computer or in a folder on the
 * person's: null for any other action.
 */
export function commandOf(action: {
  toolRef: string;
  args?: unknown;
}): string | null {
  if (!/^(computer_|host[/_])/.test(action.toolRef)) return null;
  const command =
    action.args && typeof action.args === "object"
      ? (action.args as { command?: unknown }).command
      : undefined;
  return typeof command === "string" && command.trim() ? command : null;
}

/**
 * The files a held reply carries, as the server names them on its request (`args.files`): what a
 * Bot sent from its computer with a reply in a group, shown with the words so the person sees the
 * files they would share. Anything not shaped like one is left out.
 */
export function shareFilesOf(args: unknown): ApprovalFile[] {
  const value =
    args && typeof args === "object"
      ? (args as { files?: unknown }).files
      : undefined;
  if (!Array.isArray(value)) return [];
  return value.flatMap((file) => {
    const { id, name, mimeType, sizeBytes } = (file ?? {}) as Record<
      string,
      unknown
    >;
    return typeof id === "string" &&
      id &&
      typeof name === "string" &&
      typeof mimeType === "string" &&
      typeof sizeBytes === "number"
      ? [
          {
            id,
            name,
            mimeType,
            sizeBytes,
            said: fileWords({ name, mimeType, sizeBytes }),
          },
        ]
      : [];
  });
}

/**
 * Lines that say nothing but which screenshots go with the action are left out: the card draws the
 * pictures themselves, and a line of their ids ("File: 3f2a…") said nothing a person could read.
 */
export function withoutPictureNames<Line extends { value: string }>(
  lines: readonly Line[],
  pictures: readonly { id: string }[] | undefined,
): Line[] {
  if (!pictures?.length) return [...lines];
  return lines.filter((line) => {
    let left = line.value;
    for (const { id } of pictures) left = left.replaceAll(id, "");
    return left === line.value || /[\p{L}\p{N}]/u.test(left);
  });
}

/** A line the item and the arguments both give (a subject) is shown once, as the app has it. */
function once(lines: readonly ApprovalLine[]): ApprovalLine[] {
  return lines.filter(
    (line, index, all) =>
      all.findIndex((other) => other.label === line.label) === index,
  );
}

/**
 * What an app's action would do: where it goes, what it is called, and the words it writes, read from the names
 * of its arguments (`actionSummary`), so an app nobody has seen before reads the same way. Where the action names
 * something by its id, the server describes it as the app does (`item`): those lines come first, then the
 * arguments'. The words are the arguments' own, or else the item's, as a preview of the thing the id names.
 */
function actionBody(action: ApprovalBodyAction): ApprovalBodyShape {
  const described = actionSummary(approvalItemOf(action.target));
  const called = actionSummary(action.args);
  const lines = once(
    withoutPictureNames(
      [
        ...described.where,
        ...described.title,
        ...described.rest,
        ...called.where,
        ...called.title,
        ...called.rest,
      ],
      action.pictures,
    ),
  );
  const message = called.message ?? described.message;
  if (lines.length === 0 && !message) return { kind: "none" };
  return {
    kind: "action",
    lines,
    message,
    preview: !called.message && Boolean(message),
  };
}

/**
 * What an approval shows under its question, whatever draws it: a change's before and after first, then a share's
 * words and files, then a computer's command, then an app's action, then anything else's arguments.
 */
export function approvalBodyOf(action: ApprovalBodyAction): ApprovalBodyShape {
  const change = approvalChangeOf(action);
  if (change) {
    if (action.toolRef === RUN_ROUTINE_REF)
      return {
        kind: "change",
        change,
        // A run changes nothing about the routine: each row is a value, and one with none says nothing.
        rows: (change.changes ?? []).filter((row) => row.after?.trim()),
        values: true,
      };
    return { kind: "change", change, rows: changeRows(change), values: false };
  }
  const share = shareWords(action);
  if (share) {
    const files = shareFilesOf(action.args);
    if (!share.text && files.length === 0) return { kind: "none" };
    return {
      kind: "share",
      // Which message an edit replaces, by its first line, as the server describes it.
      item: approvalDetails(approvalItemOf(action.target)),
      text: share.text,
      forBot: share.forBot,
      files,
    };
  }
  const command = commandOf(action);
  if (command) return { kind: "command", command };
  if (isAppToolAction(action)) return actionBody(action);
  const lines = once(
    withoutPictureNames(
      [
        ...approvalDetails(approvalItemOf(action.target)),
        ...approvalDetails(action.args),
      ],
      action.pictures,
    ),
  );
  return lines.length ? { kind: "details", lines } : { kind: "none" };
}
