import {
  type AttachmentLimits,
  classifyAttachment,
  emptyFileRefusal,
  formatAttachmentLimit,
  largestAttachmentBytes,
  MAX_ATTACHMENTS_PER_MESSAGE,
  mediaTypeOf,
  unshowablePictureRefusal,
  unshowablePictureTypeOfName,
} from "@/lib/channels/attachments";
import { newId } from "@/lib/new-id";
import type { RejectedFile } from "./rejected-files";

/**
 * Pure boundary between a raw file pick (drag, paste, or the file dialog) and what the composer
 * is willing to stage. Nothing here touches state or the network: it only sorts files the caller
 * already has in hand into what to keep and what to refuse, and why.
 */

export type ScreenedFiles = {
  accepted: File[];
  rejected: RejectedFile[];
};

/**
 * WHAT IS REFUSED HERE, BEFORE ANY UPLOAD, IS ONLY WHAT THE SERVER IS SURE TO REFUSE WHATEVER THE
 * FILE'S BYTES TURN OUT TO BE: an empty file, a picture OpenBot can't show (an SVG, a HEIC photo,
 * judged as the server judges it: `unshowablePictureOf`), and a file over the largest limit the server takes
 * (`largestAttachmentBytes`). Any other file is staged and uploaded, and the server decides what it
 * is from its bytes: read as a picture, text or a document, kept as a download, or refused, with
 * the limit for its kind. That refusal reaches the person in the server's words (`uploadToChannel`).
 *
 * THE KIND IS NOT GUESSED HERE FOR A LIMIT. The browser's type for a file is whatever the computer
 * has registered for its extension (a `.csv` is `application/vnd.ms-excel` on Windows with Excel, a
 * `.ts` is `video/mp2t` in Chrome), and the server never reads it: it sniffs the bytes. A screen that
 * held each kind to its own limit from that string refused files the server takes and let through
 * files it refuses, so the one ceiling it can be sure of is the largest.
 *
 * Empty and picture are judged before the per-message cap is ever consulted, and the cap only counts
 * files that cleared them. A refused SVG must never eat a slot that a real, acceptable file could
 * have used.
 */
export function screenPickedFiles(
  files: readonly File[],
  options: {
    alreadyStaged: number;
    /**
     * The server's limits (`attachmentLimitsQueryOptions`), or the defaults until it has said. Asked
     * for rather than read from `shared/attachments.ts`: a server may take larger files than those
     * constants, and a refusal here has to name the number the server will enforce.
     */
    limits: AttachmentLimits;
  },
): ScreenedFiles {
  const loosest = largestAttachmentBytes(options.limits);
  const accepted: File[] = [];
  const rejected: RejectedFile[] = [];

  for (const file of files) {
    // Nothing to read and nothing to download: refused here, in the server's words, not after.
    if (file.size === 0) {
      rejected.push(reject(file, emptyFileRefusal(file.name)));
      continue;
    }

    const picture = unshowablePictureOf(file);
    if (picture) {
      // The server's upload route says the same sentence for the same picture, from shared code.
      rejected.push(reject(file, unshowablePictureRefusal(file.name, picture)));
      continue;
    }

    if (file.size > loosest) {
      rejected.push(
        reject(
          file,
          // The one limit the screen knows is the largest: the server holds most kinds to less, and
          // says so in its own words once it has the bytes. So it is named as the largest, never as
          // this file's.
          `'${file.name}' is too large. The largest file OpenBot takes is ${formatAttachmentLimit(loosest)}.`,
        ),
      );
      continue;
    }

    if (
      options.alreadyStaged + accepted.length >=
      MAX_ATTACHMENTS_PER_MESSAGE
    ) {
      rejected.push(
        reject(
          file,
          `'${file.name}' wasn't added. A message can take at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments.`,
        ),
      );
      continue;
    }

    accepted.push(file);
  }

  return { accepted, rejected };
}

/**
 * The picture OpenBot can't show that a picked file is, or blank, judged as the server judges it.
 *
 * BY THE NAME, WHATEVER THE BROWSER CALLED THE FILE. The server never reads the browser's type: it
 * claims a person's upload by its name (`claimedTypeOf`) and refuses a picture format it doesn't
 * show by that claim, unless the bytes are a picture it shows. So an `.svg` the browser typed as
 * `text/plain` is refused here too. Not when the browser's type is a picture OpenBot shows (a
 * `.heic` typed `image/png`): its bytes are most likely that picture, which the server keeps.
 *
 * BY THE BROWSER'S TYPE, ONLY A HEIF PICTURE (a HEIC photo, an AVIF): the server knows those by
 * their first bytes whatever they are called (`sniffHeifPicture`, server attachment-mime.ts) and
 * refuses them. Any other picture type the browser names (a camera's raw file, `.xcf`) is one the
 * server keeps as a download when its name claims no picture OpenBot refuses.
 *
 * For the pick's refusal and for the paste, which claims a paste of pictures with only their
 * address beside them.
 */
export function unshowablePictureOf(file: {
  type: string;
  name: string;
}): string {
  if (classifyAttachment(file.type) === "image") return "";
  const byName = unshowablePictureTypeOfName(file.name);
  if (byName) return byName;
  const type = mediaTypeOf(file.type);
  return HEIF_PICTURE_TYPES.has(type) ? type : "";
}

/** The types of the HEIF pictures the server refuses by their bytes (`HEIF_BRANDS`, attachment-mime.ts). */
const HEIF_PICTURE_TYPES: ReadonlySet<string> = new Set([
  "image/heic",
  "image/heic-sequence",
  "image/heif",
  "image/heif-sequence",
  "image/avif",
  "image/avif-sequence",
]);

/**
 * `newId()` RATHER THAN `crypto.randomUUID()`, AND THE DIFFERENCE HERE IS NOT COSMETIC.
 *
 * `crypto.randomUUID` exists only in a secure context. On a deployment reached at plain
 * `http://<address>` it is not there at all, so the call does not return a worse id — it THROWS.
 * The throw comes out of `screenPickedFiles`, the single door every drag, paste and file dialog
 * goes through, and it takes the WHOLE PASS with it: one SVG in a drop of eight and the seven good
 * files beside it are never staged either, with no chip, no refusal, and nothing on screen saying
 * why the gesture did nothing. The one function whose entire purpose is that a refused file still
 * gets a sentence would be the function that swallowed the drop in silence. See `lib/new-id.ts`.
 */
function reject(file: File, reason: string): RejectedFile {
  return { id: newId(), name: file.name, reason };
}
