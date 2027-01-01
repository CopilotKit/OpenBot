import {
  acceptedFileTypeOf,
  attachmentUrl,
  classifyAttachment,
} from "@openbot/shared/attachments";

/**
 * A file a Bot sent from its computer into the conversation, as its tool call's answer carries it.
 *
 * `computer_send_file` answers `{ ok: true, file: { attachmentId, name, mimeType, sizeBytes, url } }`,
 * and so does `send_file`, which carries a file's contents from wherever the Bot made it.
 * The server stored the file as an attachment of the conversation, so the card reads everything it
 * draws from this answer: a reopened conversation shows the same card from the stored answer alone,
 * and every member of the conversation reads the file from the same address.
 */
export type SentFile = {
  attachmentId: string;
  name: string;
  /** The type the server found in the bytes, which it serves the file as. */
  mimeType: string;
  sizeBytes: number;
  /** The stored form every message uses, `/api/attachments/<id>`. */
  url: string;
};

/** The file in a `computer_send_file` answer, or null when the answer carries none. */
export function sentFileOf(answer: unknown): SentFile | null {
  if (!answer || typeof answer !== "object") return null;
  const { ok, file } = answer as { ok?: unknown; file?: unknown };
  if (ok !== true || !file || typeof file !== "object") return null;
  const { attachmentId, name, mimeType, sizeBytes, url } = file as Record<
    string,
    unknown
  >;
  if (
    typeof attachmentId !== "string" ||
    !attachmentId ||
    typeof name !== "string" ||
    typeof mimeType !== "string" ||
    typeof sizeBytes !== "number" ||
    !Number.isFinite(sizeBytes) ||
    typeof url !== "string" ||
    // Only this OpenBot's stored form: the card draws the picture from it at once, so an address
    // on another host in an answer would load with no click (lib/web-resources.ts).
    !url.startsWith(attachmentUrl(""))
  )
    return null;
  return { attachmentId, name, mimeType, sizeBytes, url };
}

/**
 * The place on the Bot's computer a send named, from its call's arguments: `computer_send_file`'s
 * path (`revised/cleanup.csv`), or the name `send_file` was given, which may carry folders too. Null
 * when the call named none. The answer carries only the file's name, and two files of one name sent
 * from different folders are told apart by this alone.
 */
export function sentFromPath(args: string | undefined): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(args || "{}");
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const { path, name } = parsed as { path?: unknown; name?: unknown };
  const place = typeof path === "string" ? path : name;
  return typeof place === "string" && place.trim() ? place.trim() : null;
}

/** A size as a person reads it: 820 bytes, 14 KB, 2.3 MB. */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  const kilobytes = bytes / 1024;
  if (kilobytes < 1024) return `${Math.round(kilobytes)} KB`;
  const megabytes = kilobytes / 1024;
  return `${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`;
}

/**
 * What the card calls a file's kind, from the type the server found and the names in the one list
 * of files OpenBot reads (`ACCEPTED_FILE_TYPES`): "PNG image", "PDF", "CSV", "Diff". Plain text and
 * a file OpenBot doesn't read have no better name than their extension, so they read as "LOG file",
 * "ZIP file". With no extension (or none the server would read as one), the type decides: "Text
 * file" for text, "File" for anything else, so a binary file with no extension is never called text. A name a list keeps in lower case
 * ("diff", "shell script") starts a label with a capital.
 */
export function kindLabel(mimeType: string, name: string): string {
  const type = acceptedFileTypeOf(mimeType);
  if (type?.kind === "image") return `${type.name} image`;
  if (type && type.mimeType !== "text/plain")
    return type.name.charAt(0).toUpperCase() + type.name.slice(1);
  // A real extension only, as the server reads one (`typeOfExtension`, `claimedTypeOf`): not the
  // empty end of `notes.`, nor the `2 final` of `Report v1.2 final`. A name that is only a dot and
  // an extension (`.env`) is read by it, as the server reads it.
  const dot = name.lastIndexOf(".");
  const extension = dot === -1 ? "" : name.slice(dot + 1);
  if (/^[A-Za-z0-9+_-]{1,32}$/.test(extension))
    return `${extension.toUpperCase()} file`;
  return classifyAttachment(mimeType) === "text" ? "Text file" : "File";
}
