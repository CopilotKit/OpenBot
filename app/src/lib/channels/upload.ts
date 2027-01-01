import {
  cancelAttachmentUpload,
  completeAttachmentUpload,
  createAttachmentUpload,
  uploadAttachmentPart,
  uploadConversationAttachment,
} from "@/lib/api/generated/conversations/conversations";
import type { Attachment } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { sendRetrying } from "@/lib/api/retrying";
import { ClientError } from "@/lib/client";
import { attachmentLimitsNow } from "@/lib/deployment/attachment-limits-now";
import { organizationSignal } from "@/lib/organizations/current";
import { oneAtATime } from "./one-at-a-time";
import { trackUpload } from "./upload-progress";

/**
 * SENDING ONE PICKED FILE TO A CONVERSATION, SO THAT A SLOW CONNECTION CAN STILL SEND A LARGE ONE.
 *
 * A file sent in one request has to reach OpenBot before whatever stands in front of it gives up on
 * the request: Cloudflare, in front of OpenBot Cloud, closes any request whose body takes more than
 * 125 seconds to arrive. At 15 KB/s that is under 2MB, and sending it again changes nothing. So
 * where OpenBot offers it (the deployment's `attachmentUploadsInParts`), a file over
 * {@link PARTS_ABOVE_BYTES} goes in parts of the size OpenBot chooses, then is put together: the shape
 * of OpenAI's Uploads, Slack's external uploads, Microsoft Graph's upload sessions and Google's
 * resumable uploads. Each part is short enough to arrive, and a part that fails is sent again on its
 * own.
 *
 * Every request is tried again by itself when the failure is one that passes: no answer, a timeout,
 * a server that is busy or broken, or an edge that gave up (Cloudflare's 520 to 524). A refusal
 * (any other 4xx) is the answer and is not asked again. See {@link sendRetrying}.
 */

/** Files up to this size go in one request even where parts are offered: one part's worth. */
export const PARTS_ABOVE_BYTES = 1024 * 1024;

/**
 * ONE PART IN FLIGHT AT A TIME, ACROSS EVERY FILE IN THIS TAB.
 *
 * Several files uploading at once share one connection. Sent side by side, two parts each get half
 * of it, so each takes twice as long, and on the slow connection this exists for that pushes every
 * one of them past the edge's limit: a 1MB part at 15 KB/s takes about 70 seconds alone, and 140
 * shared. One at a time, every part takes as long as it would alone, and the files still finish
 * as soon as the connection allows. Starting and finishing an upload carry no file and don't wait.
 */
const partLane = oneAtATime();

/** The refusal to finish an upload that is missing a part. */
const PARTS_MISSING = "ATTACHMENT_PARTS_MISSING";

/**
 * The parts a refusal to finish says haven't arrived: 409 `ATTACHMENT_PARTS_MISSING`, which lists
 * them item by item (`problems`, one `partNumber` each), or every part when it lists none. Any other
 * refusal (the message already holds as many files as it may) names none, and re-sending the parts
 * wouldn't change it.
 */
export function missingPartsIn(error: unknown, partCount: number): number[] {
  if (
    !(error instanceof ClientError) ||
    error.status !== 409 ||
    error.code !== PARTS_MISSING
  )
    return [];
  const every = Array.from({ length: partCount }, (_, index) => index + 1);
  const problems = error.body?.problems;
  if (!Array.isArray(problems)) return every;
  const parts = new Set<number>();
  for (const problem of problems) {
    const partNumber = (problem as { partNumber?: unknown } | null)?.partNumber;
    if (
      Number.isInteger(partNumber) &&
      (partNumber as number) >= 1 &&
      (partNumber as number) <= partCount
    )
      parts.add(partNumber as number);
  }
  return parts.size === 0 ? every : [...parts].sort((a, b) => a - b);
}

export type UploadInput = {
  channelId: string;
  file: File;
  /** Names the message being written, so the server counts the files of one composer. */
  uploadGroup?: string;
  /** What a person reads when OpenBot refused without saying why. */
  fallback: string;
};

/**
 * WHETHER THIS OPENBOT TAKES A FILE IN PARTS (the deployment's `attachmentUploadsInParts`), ASKED
 * WHEN THE FILE IS SENT.
 *
 * Not a value a screen read while it drew: until the deployment answer arrives that reads as no,
 * and a file picked the moment the message box appeared (on a slow connection, the moment that
 * answer takes longest) went in one request for good, every try of it cut off. So the upload waits
 * for the answer itself: the one already held, or the one on its way. Only when the deployment
 * can't be read does a file go in one request, which every OpenBot takes.
 */
async function partsOffered(): Promise<boolean> {
  return (await attachmentLimitsNow()).inParts === true;
}

/**
 * Send one file to a conversation, held for the next message, and answer what OpenBot stored.
 *
 * In parts where OpenBot takes them and the file is larger than one part; otherwise in one
 * request, as every OpenBot takes it. Throws the last failure when a request was refused or never
 * passed; an upload in parts that doesn't finish is stopped on the server, so its parts don't wait
 * there for the day it takes to expire.
 */
export async function uploadAttachment({
  channelId,
  file,
  uploadGroup,
  fallback,
}: UploadInput): Promise<Attachment> {
  // The limits read, every retry and any cleanup belong to the organization where the file was picked.
  const organization = organizationId();
  const visit = organizationSignal();
  const multipart = file.size > PARTS_ABOVE_BYTES && (await partsOffered());
  visit.throwIfAborted();
  if (!multipart) {
    // One key for every try, so OpenBot recognises a try whose answer was lost as the same upload.
    const key = idempotencyKey();
    const attachment = await sendRetrying(
      () =>
        uploadConversationAttachment(
          organization,
          channelId,
          { file, uploadGroup },
          { "Idempotency-Key": key },
          { fallback, signal: visit },
        ),
      { signal: visit },
    );
    visit.throwIfAborted();
    return attachment;
  }
  const progress = trackUpload(file, visit);
  try {
    return await uploadInParts({
      organization,
      visit,
      channelId,
      file,
      uploadGroup,
      fallback,
      progress,
    });
  } finally {
    progress.done();
  }
}

async function uploadInParts({
  organization,
  visit,
  channelId,
  file,
  uploadGroup,
  fallback,
  progress,
}: UploadInput & {
  organization: string;
  visit: AbortSignal;
  progress: ReturnType<typeof trackUpload>;
}): Promise<Attachment> {
  const { signal } = progress;
  const startKey = idempotencyKey();
  /*
   * Not stopped half way when the file is removed: the upload it starts is one only its answer
   * names, and it is stopped on the server just below once that answer is in.
   */
  const upload = await sendRetrying(
    () =>
      createAttachmentUpload(
        organization,
        channelId,
        {
          name: file.name,
          sizeBytes: file.size,
          ...(uploadGroup === undefined ? {} : { uploadGroup }),
        },
        { "Idempotency-Key": startKey },
        { fallback, signal: visit },
      ),
    { signal: visit },
  );
  let finished = false;
  /** Send one part, one part at a time across the tab, and again while its failure may pass. */
  const sendPart = async (partNumber: number, arrived: number) => {
    const start = (partNumber - 1) * upload.partBytes;
    const part = file.slice(start, start + upload.partBytes);
    // The same key for every try of this part: sending a part again replaces it.
    const key = idempotencyKey();
    await sendRetrying(
      () =>
        partLane(() => {
          signal.throwIfAborted();
          return uploadAttachmentPart(
            organization,
            upload.id,
            partNumber,
            part,
            { "Idempotency-Key": key },
            {
              fallback,
              signal,
              // What has arrived, and as much of this part as has gone so far.
              onUploadProgress: (sent) =>
                progress.sent(arrived + Math.min(sent, part.size)),
            },
          );
        }),
      { signal },
    );
    return part.size;
  };
  /*
   * From the finish on, the upload completes even if the file is removed: once OpenBot has stored
   * it, the composer gives back a file with no tile like any other (its reconciler), and a request
   * stopped half way could leave one stored that nothing knows about. A new key each time it is
   * asked: a refusal is remembered under its key, and asking again after sending what was missing
   * is a different request.
   */
  const finish = () => {
    const key = idempotencyKey();
    return sendRetrying(
      () =>
        completeAttachmentUpload(
          organization,
          upload.id,
          { "Idempotency-Key": key },
          { fallback, signal: visit },
        ),
      { signal: visit },
    );
  };
  try {
    let arrived = 0;
    for (let partNumber = 1; partNumber <= upload.partCount; partNumber++) {
      arrived += await sendPart(partNumber, arrived);
      progress.sent(arrived);
    }
    signal.throwIfAborted();
    let attachment: Attachment;
    try {
      attachment = await finish();
    } catch (error) {
      /*
       * A part OpenBot says hasn't arrived, though it answered for every one: send those again,
       * once (sending a part again replaces it), and finish again. Any other refusal is the answer.
       */
      const missing = missingPartsIn(error, upload.partCount);
      if (missing.length === 0) throw error;
      for (const partNumber of missing) await sendPart(partNumber, arrived);
      attachment = await finish();
    }
    finished = true;
    visit.throwIfAborted();
    return attachment;
  } finally {
    if (!finished) {
      // Best effort: an upload nobody stops is removed when it expires.
      void cancelAttachmentUpload(organization, upload.id, {
        "Idempotency-Key": idempotencyKey(),
      }).catch(() => undefined);
    }
  }
}
