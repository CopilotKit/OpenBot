/**
 * What Report a bug lets a person add: a screenshot or a file, held to the server's own limits so a
 * file the server would refuse is refused here first, in the person's words. The server checks
 * every file again by its bytes; this only spares a wasted upload.
 */

/** At most this many files on one report. */
export const MAX_ATTACHMENTS = 3;
/** Each file at most 10 MB. */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
/** All of them together at most 25 MB. */
export const MAX_TOTAL_BYTES = 25 * 1024 * 1024;

/** The kinds the server takes, by the type the browser gives a file. */
const ALLOWED_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
  "text/plain",
  "application/json",
]);

/** The same kinds by name, for a file the browser gives no type, as it often does a .log. */
const ALLOWED_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "pdf",
  "txt",
  "log",
  "json",
]);

/** What the file picker offers, so the person is shown only the files that can be added. */
export const ATTACHMENT_ACCEPT = [
  ...ALLOWED_TYPES,
  ...[...ALLOWED_EXTENSIONS].map((extension) => `.${extension}`),
].join(",");

/** The words the screen says under the picker. */
export const ATTACHMENT_HINT =
  "Up to 3 images, PDFs or text files, 10 MB each.";

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** Whether a file is a kind the server takes. */
export function isAllowedKind(file: { name: string; type: string }): boolean {
  const type = file.type.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (type) return ALLOWED_TYPES.has(type);
  return ALLOWED_EXTENSIONS.has(extensionOf(file.name));
}

/** What adding `picked` to `kept` comes to: the files kept, and a sentence for any refused. */
export function addAttachments<
  F extends { name: string; size: number; type: string },
>(
  kept: readonly F[],
  picked: readonly F[],
): { files: F[]; refused: string | null } {
  const files = [...kept];
  const refusals: string[] = [];
  for (const file of picked) {
    if (!isAllowedKind(file)) {
      refusals.push(
        `${file.name} can't be added. Add an image, a PDF or a text file.`,
      );
      continue;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      refusals.push(`${file.name} is over 10 MB.`);
      continue;
    }
    if (files.length >= MAX_ATTACHMENTS) {
      refusals.push(`You can add up to ${MAX_ATTACHMENTS} files.`);
      break;
    }
    const total = files.reduce((sum, one) => sum + one.size, 0) + file.size;
    if (total > MAX_TOTAL_BYTES) {
      refusals.push(`${file.name} would take the files over 25 MB in all.`);
      continue;
    }
    files.push(file);
  }
  return { files, refused: refusals.length ? refusals.join(" ") : null };
}

/** A file's size the way a person reads it: "820 KB", "2.4 MB". */
export function fileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}
