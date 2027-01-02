import { acceptedFileTypeOf, classifyAttachment } from "./attachments";

/**
 * A file as a card names it under its name, in every app: what kind it is and how big ("CSV · 96 bytes"). The web's
 * file cards and OpenBot Mobile's read these, so a file reads the same wherever it is drawn (the phone had no words of
 * its own for a file a share would send, and drew none).
 */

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

/** What a file's card says under its name: its kind and its size, "CSV · 96 bytes". */
export function fileWords(file: {
  name: string;
  mimeType: string;
  sizeBytes: number;
}): string {
  return `${kindLabel(file.mimeType, file.name)} · ${fileSize(file.sizeBytes)}`;
}
