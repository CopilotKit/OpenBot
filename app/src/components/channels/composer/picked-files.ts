import {
  type AttachmentLimits,
  attachableFilesSentence,
  classifyAttachment,
  documentKindInWords,
  formatAttachmentLimit,
  largestAttachmentBytes,
  MAX_ATTACHMENTS_PER_MESSAGE,
  mediaTypeOf,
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
 * Kind and size are judged before the per-message cap is ever consulted, and the cap only counts
 * files that already cleared both. A refused SVG (or an oversized image) must never eat a slot
 * that a real, acceptable file could have used — so a file that fails kind or size is rejected
 * before it can be charged against `MAX_ATTACHMENTS_PER_MESSAGE`, and the cap check only runs
 * against files that made it this far.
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
  const { limits } = options;
  const accepted: File[] = [];
  const rejected: RejectedFile[] = [];

  for (const file of files) {
    /*
     * The same normalisation `classifyAttachment` runs, because the wording below has to be about
     * the same string the kind was decided from. It used to compare `file.type` raw, so an SVG off
     * a clipboard (`image/svg+xml;charset=utf-8`) was still refused — but with the generic image
     * sentence rather than the one that says why this format in particular is not accepted. The
     * server gives the specific reason for the same file, so the two refusals disagreed.
     */
    const mediaType = mediaTypeOf(file.type);
    const kind = classifyAttachment(file.type);

    if (kind === "unsupported-image") {
      rejected.push(
        reject(
          file,
          // Ends with what can be attached, as the server's refusal of a type does.
          `${
            mediaType === "image/svg+xml"
              ? `'${file.name}' can't be attached. SVG files aren't accepted.`
              : `'${file.name}' isn't a supported image format.`
          } ${attachableFilesSentence()}`,
        ),
      );
      continue;
    }

    /*
     * A TYPE OPENBOT DOES NOT TAKE IS NOT A REFUSAL HERE: THE SERVER READS THE BYTES.
     *
     * The browser's type for a file is whatever the computer has registered for its extension, and
     * for a plain text file that is often the name of something else. A `.pdb` protein structure
     * is `chemical/x-pdb` on Linux, and a Windows machine with chemistry software installed names
     * `.mol` and `.cif` too. Every one of those is text, and the server takes it as text: it keeps
     * only a claim OpenBot acts on and reads the bytes for the rest, so a text file is stored as
     * `text/plain` and anything else is refused by its bytes. Refusing the name here turned the
     * person away from a file the server would have taken.
     *
     * The same holds for a browser that named nothing (`application/octet-stream`, `""`), which is
     * where this branch began: `sniffMimeType` throws those claims away and reads the bytes.
     *
     * The cost, stated because it is real: a genuinely unreadable file (a `.zip`, an old `.doc`)
     * now takes a round trip to be refused, in the server's words rather than ours. That is the
     * right way round. The server has the bytes; this screen has a string somebody else wrote.
     * Images are still refused here by name, as the server refuses them: an SVG, a HEIC.
     */
    const unnamed = kind === "unsupported";

    if (kind === "image" && file.size > limits.imageBytes) {
      rejected.push(
        reject(
          file,
          `'${file.name}' is too large for an image. The limit is ${formatAttachmentLimit(limits.imageBytes)}.`,
        ),
      );
      continue;
    }

    if (kind === "text" && file.size > limits.fileBytes) {
      rejected.push(
        reject(
          file,
          `'${file.name}' is too large for a text file. The limit is ${formatAttachmentLimit(limits.fileBytes)}.`,
        ),
      );
      continue;
    }

    if (kind === "document" && file.size > limits.documentBytes) {
      rejected.push(
        reject(
          file,
          `'${file.name}' is too large for ${documentKindInWords(mediaType, "one")}. The limit is ${formatAttachmentLimit(limits.documentBytes)}.`,
        ),
      );
      continue;
    }

    // The LOOSE ceiling for a file whose kind only its bytes will tell, because this screen does not know which
    // of the limits applies to it. Guessing the tight one would put back exactly the refusal this
    // branch exists to remove; the server applies the right limit once it has the bytes.
    const loosest = largestAttachmentBytes(limits);
    if (unnamed && file.size > loosest) {
      rejected.push(
        reject(
          file,
          `'${file.name}' is too large. The limit is ${formatAttachmentLimit(loosest)}.`,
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
