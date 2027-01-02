import type { Attachment, AttachmentsConfig } from "@copilotkit/react-core/v2";
import { deleteAttachment } from "@/lib/api/generated/conversations/conversations";
import { mayPass } from "@/lib/api/may-pass";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import {
  ACCEPTED_IMAGE_MIME,
  type AttachmentLimits,
  attachmentUrl,
  classifyAttachment,
  largestAttachmentBytes,
} from "@/lib/channels/attachments";
import { uploadAttachment } from "@/lib/channels/upload";
import { wasCancelled } from "@/lib/channels/upload-progress";
import { ClientError } from "@/lib/client";
import { newId } from "@/lib/new-id";
import { pastedTextOfFile } from "./pasted-text";

/**
 * Uploads a picked file to this deployment and hands the composer a link to it, never the bytes.
 *
 * Neither `AttachmentUploadResult` nor `AttachmentUploadError` is exported by anything installed
 * here: `@copilotkit/shared` declares both, but it is not a dependency of `app/` — the only
 * installed CopilotKit package in this workspace is `react-core`, and its `v2` entry point does
 * not re-export these two. They are derived instead from `AttachmentsConfig["onUpload"]` /
 * `["onUploadFailed"]`, the one signature that IS public, so they can never drift from what the
 * SDK actually calls.
 */
type AttachmentUploadResult = Awaited<
  ReturnType<NonNullable<AttachmentsConfig["onUpload"]>>
>;
type AttachmentUploadError = Parameters<
  NonNullable<AttachmentsConfig["onUploadFailed"]>
>[0];

/** The shape `POST /api/channels/:channelId/attachments` sends back on success. */
type UploadedAttachment = {
  id: string;
  name: string;
  mimeType: string;
};

/**
 * The SDK's `onUpload`, scoped to one channel.
 *
 * The file goes through `uploadAttachment` (`lib/channels/upload.ts`): in parts where this OpenBot
 * takes them (the deployment's `attachmentUploadsInParts`, read when the file is sent) and the file
 * is larger than one part, so a slow connection can still send it; in one request otherwise. Each
 * request is tried
 * again by itself while its failure may pass, so nobody is asked to try again.
 *
 * Supplying this is what keeps the bytes out of browser state: with `onUpload` set, the SDK never
 * calls its own `readFileAsBase64` and never retains the `File` it was handed, so no copy of the
 * bytes lives on past this call. Returning a `url` source rather than a `data` one is the other
 * half of that: it is what puts a small reference in the sent message instead of megabytes of
 * base64 riding along in it.
 */
export function uploadToChannel(
  channelId: string,
  uploadGroup: string,
  /**
   * What a file that never got through is to be done with: attached again, as the SDK takes a
   * failed chip off the strip; or sent again, as a held composer keeps it on the draft
   * (`uploadHeldFiles`), where attaching it again would send it twice.
   */
  again: "attach" | "send" = "attach",
): (file: File) => Promise<AttachmentUploadResult> {
  return async (file: File): Promise<AttachmentUploadResult> => {
    // Named after the file rather than left empty, for every way this can go wrong. It is the only
    // sentence anybody gets: the composer keeps the string verbatim and shows it as the reason.
    // Starts with the name in quotes, as the server's refusals do, so a list of refusals that puts
    // the name first shows it once (`refusalAfterName`).
    const couldNotUpload = new Error(
      `'${file.name}' couldn't be uploaded. Try again.`,
    );
    let body: unknown;
    try {
      body = await uploadAttachment({
        channelId,
        file,
        uploadGroup,
        // What is said when the server sent no sentence of its own, a proxy's error page included.
        fallback: couldNotUpload.message,
      });
    } catch (error) {
      // Taken off the composer by the person: the composer says nothing for it (`wasCancelled`).
      if (wasCancelled(file)) throw error;
      /*
       * Tried again until it was no use: the connection, or OpenBot, never let it through. Trying
       * once more by hand would only do the same, so the sentence doesn't ask for that.
       */
      if (mayPass(error))
        throw new Error(
          `'${file.name}' couldn't be uploaded. Check your connection, then ${
            again === "send" ? "send it again" : "attach it again"
          }.`,
          { cause: error },
        );
      /*
       * The server phrases refusals in the product's voice — naming the mime type or the limit
       * that was actually hit — so its sentence is preferred whenever it has really sent one:
       * `said`, never `message`, which is the fallback above when it sent none (a proxy's page).
       * Only a refusal in its words under a code that names the file's size or kind is the file's
       * own (`FILE_REFUSAL_CODES`); any other refusal is of the person or the request (a lapsed
       * session, the cap, a conversation left), and the file is worth sending again once that is
       * put right.
       */
      const said =
        error instanceof ClientError && error.status < 500
          ? refusalIn({ error: error.said })
          : undefined;
      if (said && FILE_REFUSAL_CODES.has((error as ClientError).code ?? ""))
        throw new UploadRefused(said.message, { cause: error });
      throw new Error(said?.message ?? couldNotUpload.message, {
        cause: error,
      });
    }

    if (!isUploadedAttachment(body)) {
      throw couldNotUpload;
    }

    return {
      type: "url",
      value: attachmentUrl(body.id),
      mimeType: body.mimeType,
      metadata: { attachmentId: body.id, filename: body.name },
    };
  };
}

/**
 * THE SERVER REFUSED THE FILE ITSELF, IN ITS OWN SENTENCE: its kind, its size, or its contents, the
 * same answer however often it is sent. Any other failure (the connection, the server's own error, a
 * refusal of the person or the request) may pass, so the file is worth sending again; this one is not. `uploadHeldFiles` reads the
 * difference to leave a refused file off the draft it gives back.
 */
export class UploadRefused extends Error {}

/**
 * The problem codes the upload routes refuse a file itself with, read by code rather than status
 * because the two routes answer its size with different statuses. A file sent in one request is
 * refused for its size 413 `PAYLOAD_TOO_LARGE` (server channels/attachments.ts
 * `stageReceivedFile`); one sent in parts 422 `ATTACHMENT_TOO_LARGE`, when it is started or put
 * together (attachment-uploads.ts). Both refuse its kind or its contents 415
 * `UNSUPPORTED_MEDIA_TYPE`. Their 400 refuses an empty file, which the composer never sends
 * (`screenPickedFiles`), and otherwise a request, as their 401, 403, 404 and 409 refuse the person.
 */
const FILE_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "PAYLOAD_TOO_LARGE",
  "ATTACHMENT_TOO_LARGE",
  "UNSUPPORTED_MEDIA_TYPE",
]);

/**
 * The server's own sentence, when it has actually sent one.
 *
 * `??` was doing this job and could not: it steps in only for `null` and `undefined`, so
 * `{"error":""}` — or a whitespace-only one, or a number — was preferred over the fallback and
 * reached the strip as a file refused with NO REASON BESIDE IT. A refusal with nothing to read is
 * indistinguishable from a bug, which is the one thing this whole path exists to avoid.
 */
function refusalIn(body: unknown): Error | undefined {
  if (typeof body !== "object" || body === null) {
    return undefined;
  }
  const { error } = body as { error?: unknown };
  if (typeof error !== "string" || error.trim().length === 0) {
    return undefined;
  }
  return new Error(error);
}

/**
 * Every field this function is about to hand the SDK, present and a string.
 *
 * `id` is checked for content and not merely for type, because it is the one that becomes a URL:
 * an empty id makes `/api/attachments/`, which is a different endpoint entirely rather than a
 * broken one.
 */
function isUploadedAttachment(body: unknown): body is UploadedAttachment {
  if (typeof body !== "object" || body === null) {
    return false;
  }
  const { id, name, mimeType } = body as Record<string, unknown>;
  return (
    typeof id === "string" &&
    id.length > 0 &&
    typeof name === "string" &&
    typeof mimeType === "string"
  );
}

/**
 * WHAT THE `+` BUTTON'S FILE DIALOG IS GIVEN AS `accept`: NOTHING, BUT ON AN IPHONE OR AN IPAD.
 *
 * Everywhere else the dialog has no filter, so it offers every file: any file but a picture OpenBot
 * can't show can be attached, and a filtered dialog greys out a zip.
 *
 * ON iOS AND iPadOS THE FILTER IS WHAT MAKES A HEIC PHOTO ARRIVE AS A JPEG. Safari's file picker
 * (WebKit's `WKFileUploadPanel`) asks the photo library for the "compatible" form of a photo, which
 * converts HEIC to JPEG, only when `accept` names image types and none of them is the generic one.
 * With no `accept`, with `*\/*` (which WebKit reads as no filter) or with `image/*` (the generic image
 * type), it asks for the "current" form and a HEIC photo arrives as HEIC, which OpenBot refuses
 * (WebKit commit 275726@main, March 2024: "only transcode when accept restricts image types"; bugs
 * 273444 and 292350). And the photo is converted to the FIRST type listed (bug 303803), so JPEG
 * comes first. So `image/*,*\/*` would not convert anything. `application/octet-stream` is
 * `public.data` to iOS, which every file conforms to, so the Files picker still offers every file.
 * Not verified on a device: worked out from WebKit's source and those bugs.
 */
export const APPLE_MOBILE_FILE_PICKER_ACCEPT = [
  "image/jpeg",
  ...ACCEPTED_IMAGE_MIME.filter((type) => type !== "image/jpeg"),
  "application/octet-stream",
].join(",");

/** The file dialog's `accept`: undefined (every file) but on an iPhone or iPad. */
export function filePickerAccept(appleMobile: boolean): string | undefined {
  return appleMobile ? APPLE_MOBILE_FILE_PICKER_ACCEPT : undefined;
}

/**
 * `AttachmentsConfig` for one channel's composer.
 *
 * `accept` IS THE WILDCARD, AND THAT IS THE WHOLE OF THE TYPE POLICY MOVING TO ONE PLACE RATHER
 * THAN BEING ABANDONED.
 *
 * It used to be `[...ACCEPTED_IMAGE_MIME, ...ACCEPTED_TEXT_MIME].join(",")`, and that was a second
 * gate standing behind `screenPickedFiles` — a stricter one, applying a different rule, phrased for
 * a machine. `useAttachments.processFiles` runs it with `matchesAcceptFilter`, whose non-wildcard,
 * non-extension branch is a bare `file.type === filter`. `screenPickedFiles` deliberately passes a
 * claim that names no format (`application/octet-stream`, `""` — see the long note at
 * `picked-files.ts`) so the server can sniff the bytes; none of those strings equals any of the
 * eight, so the SDK refused every one of them before a request was ever made, with
 * `File "notes.txt" is not accepted. Supported types: image/png,…`. That branch was dead in the
 * running app, the drift it exists to close was still open, and the sentence somebody read was the
 * one `stageFiles` promises a screened file can never produce.
 *
 * Widening the list instead was the other option and is not enough: `""` cannot be written as an
 * accept entry at all, and `namesNoFormat` also passes anything not shaped like a MIME type, which
 * is an open set. There is no string that means what the screen means.
 *
 * WHAT THIS COSTS, STATED PLAINLY: nothing, because the SDK's filter was never reachable except
 * through us. `stageFiles` is the only caller of `processFiles` — the composer supplies its own
 * drop handler and its own `onChange`, so the hook's `handleDrop` and `handleFileUpload` are never
 * used — and the hook's own `document` paste listener is inert here, because it is scoped by a
 * `containerRef` this composer deliberately never hands it (see `containerRef` in `composer.tsx`).
 * So every file that reaches `processFiles` has already been through `screenPickedFiles`, which
 * refuses an empty file, a picture OpenBot can't show, a file over the largest limit and one past
 * the per-message cap, and phrases its refusals for a person. The `+` button's file dialog has no filter either
 * (`filePickerAccept`, which gives one only on an iPhone or iPad, to keep HEIC photos converting):
 * any file but a picture OpenBot can't show can be attached, and a dialog that greyed out a zip or
 * a molecule file would turn away a file the server keeps.
 *
 * `maxSize` is the largest of the server's limits (`largestAttachmentBytes`): the SDK config has
 * only one number for every kind of file, and so has the screen. A tighter limit for one kind (text,
 * on a server that keeps 1MB for it) is enforced by the server on arrival, which reads the bytes
 * and is the authority on the kind, and its refusal is shown in its words (`uploadToChannel`). It
 * is left in place, unlike `accept`, because it can only ever agree with the screen: the loosest
 * thing `screenPickedFiles` passes is a file of exactly that size, given the same limits, so this
 * backstop cannot fire on a file we accepted.
 */
export function attachmentsConfigFor(
  channelId: string,
  uploadGroup: string,
  onUploadFailed: (error: AttachmentUploadError) => void,
  /**
   * EVERY SERVER ROW THIS COMPOSER CREATES, REPORTED THE MOMENT IT EXISTS.
   *
   * `onUpload`'s answer normally reaches the composer the long way round, by the SDK writing it
   * onto the placeholder it minted — and that write is a no-op if the placeholder is gone, which is
   * what happens when somebody removes a chip whose upload is still in flight. The row is on the
   * server by then and the only handle to it was in that discarded answer, so the count the server
   * enforces and the count the screen shows drift apart by one, and the next pick is refused with a
   * 409 naming a file nobody can see. That is verbatim the failure `uploadGroup` was added to end.
   *
   * So the id is reported here as well, where it cannot be dropped, and `composer.tsx` reconciles
   * what it was told against what is actually on the strip. It is a separate channel rather than a
   * `wasCancelled(placeholderId)` predicate on the way in — the shape that suggests itself — for a
   * blunt reason: `onUpload` is handed a `File` and nothing else. The SDK mints the placeholder id
   * itself and never tells us which one this call belongs to, so there is no id here to be asked
   * about. Reporting the row and reconciling afterwards needs no such correlation.
   */
  onUploaded: (attachmentId: string) => void,
  /**
   * The limits `screenPickedFiles` screened against, so the two agree: as they are, or read each
   * time a pick reaches the SDK (the composer's, which can change between renders; see
   * `screeningLimits` in `composer.tsx`).
   */
  limits: AttachmentLimits | (() => AttachmentLimits),
  /**
   * Each object URL made for a picture's chip, so the composer can revoke it once the chip has
   * gone. See {@link previewUrlOf}.
   */
  onPreview: (previewUrl: string) => void = () => {},
): AttachmentsConfig {
  const upload = uploadToChannel(channelId, uploadGroup);
  const limitsNow = typeof limits === "function" ? limits : () => limits;
  return {
    enabled: true,
    accept: "*/*",
    // Read when the SDK checks a pick, not when this was made: see `limits`. None for the files a
    // saved draft puts back, which the server already took (`putBackStoredFiles`).
    get maxSize() {
      return puttingBack
        ? Number.POSITIVE_INFINITY
        : largestAttachmentBytes(limitsNow());
    },
    onUpload: async (file) => {
      /*
       * A file a saved draft is putting back was uploaded before, so it is not uploaded again: the
       * answer it got then is the answer now. Still reported through `onUploaded`, so a chip put back
       * and then removed gives its row back like any other.
       */
      const restored = restoredUploadOf(file);
      if (restored) {
        const rowId = stagedRowId(restored);
        if (rowId !== undefined) onUploaded(rowId);
        return restored;
      }
      const answer = await upload(file);
      /*
       * A PICTURE'S CHIP IS DRAWN FROM THE FILE ON THIS DEVICE. Drawn from the server's address, the
       * browser downloaded the whole file again straight after uploading it, to draw an 80px square,
       * and pictures go up to 100MB. Only for a file the server read as a picture.
       */
      let uploaded = answer;
      if (answer.mimeType && classifyAttachment(answer.mimeType) === "image") {
        const previewUrl = URL.createObjectURL(file);
        onPreview(previewUrl);
        uploaded = {
          ...answer,
          metadata: { ...answer.metadata, previewUrl },
        };
      }
      // A paste keeps its words on its tile, so pressing the tile puts them back without a download.
      const pastedText = pastedTextOfFile(file);
      if (pastedText !== undefined) {
        uploaded = {
          ...uploaded,
          metadata: { ...uploaded.metadata, pastedText },
        };
      }
      const rowId = stagedRowId(uploaded);
      /*
       * `uploadToChannel` has already refused any answer without a non-empty `id`
       * (`isUploadedAttachment`), so this is narrowing rather than a real branch — `metadata` is
       * declared `unknown` by the SDK and has to be re-read as something. It is not silently
       * skipped if it ever does come back empty: the row would be one this composer never learned
       * about, which is the sweeper's to collect, and pretending otherwise by passing `undefined`
       * down would put `DELETE /api/attachments/undefined` on the wire.
       */
      if (rowId !== undefined) {
        onUploaded(rowId);
      }
      return uploaded;
    },
    onUploadFailed,
  };
}

/**
 * `AttachmentsConfig` for a composer whose conversation does not exist yet: `/channel/new` and the
 * home screen, where the first message is what creates the conversation.
 *
 * NOTHING IS UPLOADED HERE, because an upload belongs to a conversation and there is none to give
 * it. The picked file is held in this tab instead, on the attachment's own metadata, and
 * `uploadHeldFiles` sends it once the first message has made the conversation. Holding the file,
 * and not creating the conversation at the first pick, is what keeps an abandoned screen clean:
 * somebody who attaches a file and walks away leaves no empty conversation in their sidebar and no
 * row on the server counting against their limit until the sweeper finds it a day later.
 *
 * The chip's preview is an object URL onto the file, never its bytes as base64 in React state.
 * `onHeld` reports each one so the composer can revoke it once the chip has gone.
 *
 * Every file still reaches this through `screenPickedFiles` first, so kind, size and the per-message
 * cap are refused here in the same words as in a conversation. The server is still the authority:
 * it sniffs the bytes when `uploadHeldFiles` sends them, and its refusal comes back to the composer
 * with the draft.
 */
export function heldAttachmentsConfig(
  onUploadFailed: (error: AttachmentUploadError) => void,
  onHeld: (previewUrl: string) => void,
  /** The limits `screenPickedFiles` screened against, so the two agree; see `attachmentsConfigFor`. */
  limits: AttachmentLimits | (() => AttachmentLimits),
): AttachmentsConfig {
  const limitsNow = typeof limits === "function" ? limits : () => limits;
  return {
    enabled: true,
    accept: "*/*",
    get maxSize() {
      return largestAttachmentBytes(limitsNow());
    },
    onUpload: async (file) => {
      const readsAsText = await isTextFile(file);
      const previewUrl = URL.createObjectURL(file);
      onHeld(previewUrl);
      return {
        type: "url",
        value: previewUrl,
        metadata: { heldFile: file, filename: file.name, readsAsText },
      };
    },
    onUploadFailed,
  };
}

/**
 * A STAGED FILE A SAVED DRAFT IS PUTTING BACK ON THE STRIP.
 *
 * The SDK's hook has no way to add an attachment that is already uploaded: its only door is
 * `processFiles`, which makes a placeholder per `File` and asks `onUpload` for the answer. So a
 * file put back goes through that same door as an empty stand-in named and typed like the original,
 * and `onUpload` recognises the stand-in and answers with what the upload said the first time. The
 * chip it makes is the one the original upload made: the same stored row, name, type and size.
 */
const restoredUploads = new WeakMap<File, AttachmentUploadResult>();

export function restoringFile(saved: {
  attachmentId: string;
  url: string;
  mimeType?: string;
  filename?: string;
  size?: number;
  pastedText?: string;
}): File {
  const name = saved.filename ?? "Attachment";
  const stand = new File([], name, { type: saved.mimeType ?? "" });
  // The strip shows the size the placeholder was made with; the stand-in has no bytes of its own.
  if (saved.size !== undefined) {
    Object.defineProperty(stand, "size", { value: saved.size });
  }
  restoredUploads.set(stand, {
    type: "url",
    value: saved.url,
    ...(saved.mimeType ? { mimeType: saved.mimeType } : {}),
    metadata: {
      attachmentId: saved.attachmentId,
      filename: name,
      // A long paste keeps its words, so its tile can still put them back in the box.
      ...(typeof saved.pastedText === "string"
        ? { pastedText: saved.pastedText }
        : {}),
    },
  });
  return stand;
}

/** Whether `putBackStoredFiles` is handing stand-ins to the SDK, for `maxSize` to ask nothing of them. */
let puttingBack = false;

/**
 * PUT A SAVED DRAFT'S STORED FILES BACK ON THE STRIP, WITH NO LIMIT ASKED OF THEM AGAIN.
 *
 * The server took each of these, under this OpenBot's limits. Held to `maxSize` again, a file over
 * the limits the composer has right now (the defaults, while the deployment's are on their way or
 * when reading them failed) was refused by the SDK in its own words, its row left staged with no chip
 * to remove it by, and the draft saved without it. The SDK reads `maxSize` once, as `processFiles`
 * starts and before it waits on anything, so it is lifted for that synchronous start only: no other
 * pick can reach the SDK in between.
 */
export function putBackStoredFiles(
  process: (files: File[]) => Promise<void>,
  saved: readonly Parameters<typeof restoringFile>[0][],
): Promise<void> {
  const stands = saved.map(restoringFile);
  puttingBack = true;
  try {
    return process(stands);
  } finally {
    puttingBack = false;
  }
}

/** What the first upload answered for a stand-in made by `restoringFile`, if `file` is one. */
function restoredUploadOf(file: File): AttachmentUploadResult | undefined {
  return restoredUploads.get(file);
}

/** The object URL a picture's chip is drawn from, when this tab has the file. */
export function previewUrlOf(
  carrier: { metadata?: unknown } | undefined,
): string | undefined {
  const metadata = carrier?.metadata as { previewUrl?: unknown } | undefined;
  return typeof metadata?.previewUrl === "string" && metadata.previewUrl
    ? metadata.previewUrl
    : undefined;
}

/** The file a held composer is keeping for an attachment, or `undefined` for a stored one. */
export function heldFileOf(
  carrier: { metadata?: unknown } | undefined,
): File | undefined {
  const metadata = carrier?.metadata as { heldFile?: unknown } | undefined;
  return metadata?.heldFile instanceof File ? metadata.heldFile : undefined;
}

/**
 * Whether a held file is text, as the server will judge it once it has the file: read for the "may
 * be cut" hint, which bytes that aren't text rule out whatever the file's name or type claims, as
 * the server keeps such a file as an unread download (`mayBeReadAsText` in composer.tsx). Undefined
 * for a file this tab doesn't hold, or whose bytes it couldn't read.
 */
export function heldReadsAsText(
  carrier: { metadata?: unknown } | undefined,
): boolean | undefined {
  const metadata = carrier?.metadata as { readsAsText?: unknown } | undefined;
  return typeof metadata?.readsAsText === "boolean"
    ? metadata.readsAsText
    : undefined;
}

/**
 * Whether a file is text by the server's rule (`isText`, server attachment-mime.ts, which the upload
 * stream asks of every byte past the first: upload-stream.ts `inspectUpload`): UTF-8 throughout,
 * its last character whole, and no NUL. Read to its end, as the server reads it, and no further
 * than its first byte that isn't text. Undefined when the bytes can't be read: the hint then says
 * "may", which is never false.
 */
async function isTextFile(file: File): Promise<boolean | undefined> {
  if (file.size === 0) return false;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = file.stream().getReader();
  } catch {
    return undefined;
  }
  try {
    for (;;) {
      const read = await reader.read().catch(() => undefined);
      if (read === undefined) return undefined;
      if (read.done) {
        // A character cut off at the very end is not text, as the server's last decode says.
        decoder.decode();
        return true;
      }
      if (read.value.includes(0)) return false;
      // `stream` carries a character split between two chunks to the next, so it is judged whole.
      decoder.decode(read.value, { stream: true });
    }
  } catch {
    return false;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

/**
 * Send the files a held composer kept, now that the first message has created the conversation.
 *
 * Each comes back as the conversation's own composer would have made it: a `url` source naming the
 * stored row with the type the server sniffed, and `attachmentId` on its metadata. So the first
 * message is sent, stamped and drawn exactly like every later one (`toMessageContent` in
 * `channel-chat.tsx`). An attachment that already names a stored row is passed through untouched.
 *
 * ALL OR NOTHING. When one file fails, the rows that did land are deleted before the failure is
 * thrown, and the deletes are awaited: the caller discards the conversation next, and a row whose
 * conversation has gone can no longer be deleted by anybody but the sweeper. The draft goes back to
 * the composer with its words and its files, and the reason is the server's own sentence naming
 * each file it refused (`uploadToChannel`), as one {@link HeldFilesFailed}. A file the server
 * refused is named by it (`refused`) and left off the draft given back: on the strip, the next Send
 * would only be refused again for it, and the person would have to find which chip to take off.
 */
export async function uploadHeldFiles(
  channelId: string,
  attachments: readonly Attachment[],
): Promise<Attachment[]> {
  // One group for one message: the set the server's per-message cap counts.
  const organization = organizationId();
  const upload = uploadToChannel(channelId, newId(), "send");
  const created: string[] = [];
  const settled = await Promise.allSettled(
    attachments.map(async (attachment): Promise<Attachment> => {
      const file = heldFileOf(attachment);
      if (!file) return attachment;
      const { metadata, ...source } = await upload(file);
      const sent = { ...attachment, source, metadata };
      const rowId = stagedRowId(sent);
      if (rowId !== undefined) created.push(rowId);
      return sent;
    }),
  );
  const failed = attachments.flatMap((attachment, index) => {
    const outcome = settled[index];
    return outcome?.status === "rejected"
      ? [{ attachment, reason: outcome.reason as unknown }]
      : [];
  });
  if (failed.length > 0) {
    await Promise.all(created.map((id) => discardIn(organization, id)));
    throw new HeldFilesFailed(
      failed.map(({ reason }) =>
        reason instanceof Error ? reason.message : String(reason),
      ),
      new Set(
        failed
          .filter(({ reason }) => reason instanceof UploadRefused)
          .map(({ attachment }) => attachment.id),
      ),
    );
  }
  return settled.map(
    (outcome) => (outcome as PromiseFulfilledResult<Attachment>).value,
  );
}

/**
 * Why the files a held composer kept could not go with the first message: each failure's own
 * sentence, one after another, and the attachments the server refused (by their ids on the strip),
 * which the draft given back leaves off. A file that failed any other way (the connection) stays on
 * the draft, to be sent again.
 */
export class HeldFilesFailed extends Error {
  readonly refused: ReadonlySet<string>;
  constructor(reasons: readonly string[], refused: ReadonlySet<string>) {
    super(reasons.join(" "));
    this.refused = refused;
  }
}

/** The ids of the attachments the server refused, when `error` says a held composer's send failed. */
export function refusedHeldAttachments(error: unknown): ReadonlySet<string> {
  return error instanceof HeldFilesFailed ? error.refused : new Set();
}

/**
 * GIVE BACK A STAGED ROW NOTHING WILL SEND: a chip removed from the strip, or a file uploaded for a
 * first message that was then refused.
 *
 * `removeAttachment` only filters client state, so until this existed, attach-then-change-your-mind
 * left the row staged with `attachedAt IS NULL` for good. The upload handler counts exactly those
 * rows per person per channel and refuses the ninth with "You already have 8 attachments waiting to
 * send in this channel." — naming files that are on nobody's screen, with no way back.
 *
 * BEST-EFFORT, AND DELIBERATELY UNINSPECTED. The chip is gone from the strip before this is called,
 * because that is what the person asked for; making that wait on a round trip, or reporting what
 * comes back, would put an error in front of somebody for a request they never made. There are two
 * such answers — 404 for a non-uploader, 409 for an attachment already sent — and neither is
 * actionable. `cull-staged-attachments.ts` is the backstop for whatever this misses. It resolves
 * either way, so a caller that has to wait for it can.
 */
export function discardStagedAttachment(attachmentId: string): Promise<void> {
  return discardIn(organizationId(), attachmentId);
}

function discardIn(organization: string, attachmentId: string): Promise<void> {
  return deleteAttachment(organization, attachmentId, {
    "Idempotency-Key": idempotencyKey(),
  }).then(
    () => undefined,
    () => undefined,
  );
}

/**
 * The server row an SDK attachment stands for, if it stands for one.
 *
 * `metadata` is `unknown` on the SDK's `Attachment` — it is whatever `onUpload` chose to return —
 * so every reader has to narrow it, and this is the one place that knows what we put there. Both
 * the composer's reconciler and this file's `onUpload` wrapper read it through here rather than
 * each spelling out the same cast, because the two must never disagree about what counts as a row.
 *
 * `undefined` for an attachment still uploading, which has no row yet, and for one the SDK built
 * itself without our `onUpload` — neither has anything on the server to give back.
 */
export function stagedRowId(
  carrier: { metadata?: unknown } | undefined,
): string | undefined {
  const metadata = carrier?.metadata as { attachmentId?: unknown } | undefined;
  return typeof metadata?.attachmentId === "string"
    ? metadata.attachmentId
    : undefined;
}
