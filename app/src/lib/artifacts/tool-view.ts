import { declinedByPerson } from "@openbot/shared/approval-outcomes";
import {
  ARTIFACT_EXPORT_TOOL,
  ARTIFACT_LIST_TOOL,
  ARTIFACT_MANAGE_TOOL,
  ARTIFACT_SHARE_TOOL,
  type ArtifactAccessAsked,
  type ArtifactAccessRequestEntry,
  type ArtifactBuildWarning,
  type ArtifactDrawing,
  type ArtifactCopiedFrom,
  type ArtifactDeleted,
  type ArtifactExportedFile,
  type ArtifactRef,
  type ArtifactRefusal,
  type ArtifactShareEntry,
  type ArtifactVersionEntry,
  readArtifactAnswer,
} from "@openbot/shared/artifacts/tools";
import {
  ownToolAttempt,
  ownToolFailedLabel,
  ownToolLabel,
} from "@openbot/shared/tool-name";
import {
  asText,
  CUT_OFF_SENTENCE,
  cutOffStep,
  refusalOf,
  UNOFFERED_TOOL_SENTENCE,
  unofferedTool,
} from "@/lib/plugins/tool-result";
import type { ArtifactSnapshot } from "./card";

/**
 * What one artifact tool call draws in the conversation, read from its name, its arguments and the
 * server's answer.
 *
 * RENDER ONLY. The server answers every artifact tool, for a Bot OpenBot runs and for one connected
 * over plain AG-UI alike, so this decides nothing: it reads the answer (`readArtifactAnswer`, the
 * contract in shared/artifacts/tools.ts) and says which card it is. The same answer stored in the
 * conversation draws the same card when the conversation is opened again.
 *
 * Kept apart from the components so the words a person reads for each refusal are pinned by a test
 * against the answers the server writes.
 */
export type ArtifactToolView =
  /** The call is on its way: a shimmering line, as every step reads while it works. */
  | { view: "running"; label: string; detail?: string }
  /** The turn ended, or was cut off, before the answer came back. */
  | { view: "interrupted"; label: string; attempted: string; why?: string }
  /**
   * An artifact made, changed, restored or read: its card, pinned to the version in the answer, with
   * what a page's build warned about when it warned.
   */
  | {
      view: "card";
      artifact: ArtifactSnapshot;
      warnings?: ArtifactBuildWarning[];
      /** A create: the drawing it was made from, whose canvas now opens it. */
      madeFrom?: ArtifactDrawing;
    }
  /** An artifact renamed: the name it had and the one it has now, at the version it was already at. */
  | { view: "rename"; artifact: ArtifactRef; from: string }
  /** An artifact pinned or unpinned for the person: on their Pinned list on Artifacts, or off it. */
  | { view: "pin"; artifact: ArtifactRef; pinned: boolean }
  | {
      view: "list";
      artifacts: ArtifactRef[];
      search?: string;
      /** The Bot it was narrowed to, as the call named it (a name, or an id). */
      bot?: string;
      /** The kind it was narrowed to. */
      kind?: string;
    }
  | {
      view: "versions";
      artifact: ArtifactRef;
      versions: ArtifactVersionEntry[];
    }
  | { view: "export"; artifact: ArtifactRef; file: ArtifactExportedFile }
  | {
      view: "share";
      artifact: ArtifactRef;
      shared: { visibility: string; people: ArtifactShareEntry[] };
    }
  /** An artifact deleted for everyone: what it was, with nothing left to open. */
  | { view: "deleted"; deleted: ArtifactDeleted }
  /** A private copy made: the copy, a way into it, and what it was copied from. */
  | { view: "duplicate"; artifact: ArtifactRef; from: ArtifactCopiedFrom }
  /** Access asked for: the role, and the artifact and its owner where the person can see them. */
  | { view: "access-asked"; requested: ArtifactAccessAsked }
  /** Who asked for access to an artifact the person can share, each with what they asked for. */
  | {
      view: "requests";
      artifact: ArtifactRef;
      requests: ArtifactAccessRequestEntry[];
    }
  /** A request for access turned down, without telling the person who asked. */
  | {
      view: "request-declined";
      artifact: ArtifactRef;
      request: ArtifactAccessRequestEntry;
    }
  /**
   * Nothing changed, said in one sentence a person understands. `reread` and `declined` are
   * ordinary (the Bot reads the artifact again; the person said no); `failed` did not work;
   * `blocked` was not allowed.
   */
  | { view: "notice"; tone: ArtifactNoticeTone; sentence: string }
  /** Something the contract doesn't describe (an error the run gave instead): the step's line. */
  | { view: "failed"; label: string; failedLabel?: string; why?: string };

export type ArtifactNoticeTone = "reread" | "declined" | "failed" | "blocked";

type Given = Record<string, unknown> | undefined;

function text(given: Given, key: string): string | undefined {
  const value = given?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** “Q4 launch plan”, or "the artifact" when the answer names none. */
function named(artifact: ArtifactRef | undefined): string {
  return artifact?.title.trim() ? `“${artifact.title.trim()}”` : "the artifact";
}

function capitalised(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function times(count: number): string {
  return count === 2 ? "twice" : `${count} times`;
}

/** What the line names while the call runs: the title it is making, the search, the file's format. */
function runningDetail(name: string, given: Given): string | undefined {
  if (name === ARTIFACT_LIST_TOOL) {
    const search = text(given, "search");
    return search ? `“${search}”` : undefined;
  }
  if (name === ARTIFACT_EXPORT_TOOL)
    return text(given, "format")?.toUpperCase();
  return text(given, "title");
}

/**
 * The sentence for a refusal the contract describes. A stale write is ordinary: the Bot reads the
 * artifact again and makes its change on top, so it is said quietly. An edit or a patch that could
 * not apply did not work. A share the person declined is theirs; one OpenBot's rules stopped is
 * blocked. Anything else did not work, and its reason, written for the Bot, stays in the fold.
 */
/** What `openbot_artifact_manage` didn't do, by its action: "Didn't delete “Q4 launch plan”." */
function manageNotDone(
  given: Given,
  artifact: ArtifactRef | undefined,
): string {
  switch (text(given, "action")) {
    case "delete":
      return `Didn't delete ${named(artifact)}.`;
    case "duplicate":
      return `Didn't copy ${named(artifact)}.`;
    case "request_access":
      return "Didn't ask for access.";
    case "decline_request":
      return "Didn't turn down the request.";
    default:
      return `${ownToolFailedLabel(ARTIFACT_MANAGE_TOOL) ?? "Didn't do it"}.`;
  }
}

function refusalView(
  name: string,
  refusal: ArtifactRefusal,
  given?: Given,
): ArtifactToolView | null {
  const artifact = refusal.artifact;
  if (refusal.conflict)
    return {
      view: "notice",
      tone: "reread",
      sentence: `${capitalised(named(artifact))} changed since the Bot last read it, so the Bot is reading it again.`,
    };
  if (refusal.failedEdit) {
    const { matches } = refusal.failedEdit;
    return {
      view: "notice",
      tone: "failed",
      sentence:
        matches === 0
          ? `Didn't edit ${named(artifact)}. The text it meant to change isn't there, so nothing changed.`
          : `Didn't edit ${named(artifact)}. The text it meant to change appears ${times(matches)}, so nothing changed.`,
    };
  }
  if (refusal.failedOperation)
    return {
      view: "notice",
      tone: "failed",
      sentence:
        refusal.failedOperation.index === null
          ? `Didn't update ${named(artifact)}. The change would have left it broken, so nothing changed.`
          : `Didn't update ${named(artifact)}. One of the changes couldn't be made, so nothing changed.`,
    };
  if (refusal.refused) {
    const declined = declinedByPerson(refusal.reason);
    const what =
      name === ARTIFACT_SHARE_TOOL
        ? `Didn't share ${named(artifact)}.`
        : name === ARTIFACT_MANAGE_TOOL
          ? manageNotDone(given, artifact)
          : `${ownToolFailedLabel(name) ?? "Didn't do it"}.`;
    return {
      view: "notice",
      tone: declined ? "declined" : "blocked",
      sentence: `${what} ${
        declined
          ? "You declined it."
          : refusal.unattended
            ? "That only happens when you ask for it in a conversation."
            : "It isn't allowed here."
      }`,
    };
  }
  return null;
}

/**
 * What to draw for one artifact call.
 *
 * `arriving` is whether the call's turn is still running (`ArgumentsArrivingContext`): a call with
 * no answer in a turn that has ended was cut off, and never reads as still working.
 */
export function artifactToolView({
  name,
  given,
  result,
  arriving,
}: {
  name: string;
  given?: Given;
  result: unknown;
  arriving: boolean;
}): ArtifactToolView {
  const running = ownToolLabel(name, true) ?? "Working on an artifact";
  const done = ownToolLabel(name) ?? running;
  const attempted = ownToolAttempt(name) ?? running;
  const failedLabel = ownToolFailedLabel(name) ?? undefined;

  if (result === undefined || result === null)
    return arriving
      ? { view: "running", label: running, detail: runningDetail(name, given) }
      : { view: "interrupted", label: running, attempted };

  const raw = typeof result === "string" ? result : JSON.stringify(result);
  if (cutOffStep(raw))
    return {
      view: "interrupted",
      label: running,
      attempted,
      why: CUT_OFF_SENTENCE,
    };
  if (unofferedTool(raw))
    return {
      view: "failed",
      label: done,
      failedLabel,
      why: UNOFFERED_TOOL_SENTENCE,
    };

  const answerText = asText(raw);
  const answer = readArtifactAnswer(answerText);

  if (!answer) {
    // The approval gate's own answer: the person declined on the card, or a rule refused it.
    const reason = refusalOf(answerText);
    const refused =
      reason === undefined
        ? null
        : refusalView(name, { ok: false, reason, refused: true }, given);
    return (
      refused ?? { view: "failed", label: done, failedLabel, why: answerText }
    );
  }

  if (!answer.ok)
    return (
      refusalView(name, answer, given) ?? {
        view: "failed",
        label: done,
        failedLabel,
        why: answer.reason,
      }
    );

  if ("artifacts" in answer)
    return {
      view: "list",
      artifacts: answer.artifacts,
      search: text(given, "search"),
      bot: text(given, "bot"),
      kind: text(given, "kind"),
    };
  if ("versions" in answer)
    return {
      view: "versions",
      artifact: answer.artifact,
      versions: answer.versions,
    };
  if ("file" in answer)
    return { view: "export", artifact: answer.artifact, file: answer.file };
  if ("shared" in answer)
    return { view: "share", artifact: answer.artifact, shared: answer.shared };
  if ("pinned" in answer)
    return { view: "pin", artifact: answer.artifact, pinned: answer.pinned };
  if ("renamed" in answer)
    return {
      view: "rename",
      artifact: answer.artifact,
      from: answer.renamed.from,
    };
  if ("deleted" in answer) return { view: "deleted", deleted: answer.deleted };
  if ("requested" in answer)
    return { view: "access-asked", requested: answer.requested };
  if ("duplicatedFrom" in answer)
    return {
      view: "duplicate",
      artifact: answer.artifact,
      from: answer.duplicatedFrom,
    };
  if ("requests" in answer)
    return {
      view: "requests",
      artifact: answer.artifact,
      requests: answer.requests,
    };
  if ("declined" in answer)
    return {
      view: "request-declined",
      artifact: answer.artifact,
      request: answer.declined,
    };
  // An answer that names no artifact the person can open (a delete, a request for access) has no
  // card to pin to a version: one this view doesn't draw says what happened in the fold.
  if (!("artifact" in answer))
    return { view: "failed", label: done, failedLabel, why: answerText };

  // The card is pinned to the version the answer names, read through the contract like every other
  // answer. What changed is the answer's note when it gives one, else the note the Bot wrote.
  const artifact: ArtifactSnapshot = {
    id: answer.artifact.id,
    title: answer.artifact.title,
    kind: answer.artifact.kind,
    version: answer.artifact.version,
    url: answer.artifact.url,
    note: answerNote(answerText) ?? text(given, "note") ?? null,
    restoredFrom:
      "restoredFrom" in answer && typeof answer.restoredFrom === "number"
        ? answer.restoredFrom
        : null,
  };
  const warnings = "warnings" in answer ? (answer.warnings ?? []) : [];
  const madeFrom = "madeFrom" in answer ? answer.madeFrom : undefined;
  return {
    view: "card",
    artifact,
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(madeFrom ? { madeFrom } : {}),
  };
}

/**
 * A build warning's message without the place it starts with ("src/App.tsx:3:4: "), which the card
 * shows on its own beside it. The message as it is when it names no place, or another one.
 */
export function warningMessage(warning: ArtifactBuildWarning): string {
  const place = warningPlace(warning);
  const prefix = place ? `${place}: ` : "";
  return prefix && warning.message.startsWith(prefix)
    ? warning.message.slice(prefix.length)
    : warning.message;
}

/** Where a build warning is: "src/App.tsx:3:4", "src/App.tsx:3", "src/App.tsx", or nothing. */
export function warningPlace(warning: ArtifactBuildWarning): string | null {
  if (!warning.file) return null;
  if (warning.line === undefined) return warning.file;
  return warning.column === undefined
    ? `${warning.file}:${warning.line}`
    : `${warning.file}:${warning.line}:${warning.column}`;
}

/**
 * The `note` a write's answer carries beside its artifact. The answer may arrive encoded once (a
 * connected Bot's) or twice (a built-in Bot's), as `readArtifactAnswer` reads it.
 */
function answerNote(answer: string): string | undefined {
  let value: unknown = answer;
  for (let depth = 0; depth < 2 && typeof value === "string"; depth += 1) {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (!value || typeof value !== "object") return undefined;
  const { note } = value as Record<string, unknown>;
  return typeof note === "string" && note.trim() ? note.trim() : undefined;
}
