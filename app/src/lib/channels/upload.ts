import pLimit from "p-limit";
import pRetry, { AbortError } from "p-retry";
import {
  cancelAttachmentUpload,
  completeAttachmentUpload,
  createAttachmentUpload,
  uploadAttachmentPart,
  uploadConversationAttachment,
} from "@/lib/api/generated/conversations/conversations";
import type { Attachment } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { attachmentLimitsQueryOptions } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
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
const partLane = pLimit(1);

/**
 * How each request is tried again: up to 8 tries, waiting about 1, 2, 4 and 8 seconds and then at
 * most 30, each wait drawn at random between one and two times its step (jitter), so tabs that
 * failed together don't all come back at once. The defaults of Google's and AWS's storage clients.
 */
const RETRIES = {
  retries: 7,
  minTimeout: 1000,
  factor: 2,
  maxTimeout: 30_000,
  randomize: true,
} as const;

/** The longest a server's `Retry-After` is waited out before the next try. */
const LONGEST_RETRY_AFTER_MS = 60_000;

/**
 * Whether a failed request may succeed if it is sent again unchanged, as Google's and AWS's
 * guidance for retrying uploads has it: no answer at all, a timeout (408), too many requests (429),
 * any server error (5xx, Cloudflare's 520 to 524 among them), or a refusal OpenBot itself marks
 * `retryable` (the same request's first try still running, 409 `IDEMPOTENCY_IN_PROGRESS`). Never
 * any other refusal.
 */
export function mayPass(error: unknown): boolean {
  // No answer at all: the connection dropped, or the browser gave up (`NoAnswerError`).
  if (error instanceof TypeError) return true;
  if (!(error instanceof ClientError)) return false;
  return (
    error.status === 408 ||
    error.status === 429 ||
    (error.status >= 500 && error.status <= 599) ||
    error.body?.retryable === true
  );
}

/**
 * A failure that may pass, as p-retry is handed it. p-retry never tries a TypeError again unless
 * its words are a browser's own for a lost connection, and the app says a lost connection in
 * OpenBot's words (`NoAnswerError`), so each failure worth another try goes in wrapped.
 */
class MayPass extends Error {
  constructor(readonly failure: unknown) {
    super("This request may pass if it is sent again.");
    this.name = "MayPass";
  }
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

function waitFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/** Send a request, and again while its failure may pass. Throws the last failure as it came. */
export async function sendRetrying<T>(
  send: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await pRetry(
      async () => {
        try {
          return await send();
        } catch (error) {
          if (signal?.aborted || !mayPass(error))
            throw new AbortError(asError(error));
          throw new MayPass(error);
        }
      },
      {
        ...RETRIES,
        signal,
        // A server that said how long to leave it is left that long, not only the step's wait.
        onFailedAttempt: async ({ error, retriesLeft, retryDelay }) => {
          if (retriesLeft === 0 || !(error instanceof MayPass)) return;
          const { failure } = error;
          const asked =
            failure instanceof ClientError ? failure.retryAfterMs : undefined;
          if (asked !== undefined && asked > retryDelay)
            await waitFor(
              Math.min(asked, LONGEST_RETRY_AFTER_MS) - retryDelay,
              signal,
            );
        },
      },
    );
  } catch (error) {
    throw error instanceof MayPass ? error.failure : error;
  }
}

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
  try {
    // Asked once: a file waits on this answer, and one that can't be had means one request.
    const reading = await queryClient.ensureQueryData({
      ...attachmentLimitsQueryOptions(),
      retry: false,
    });
    return reading.inParts === true;
  } catch {
    return false;
  }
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
  if (file.size <= PARTS_ABOVE_BYTES || !(await partsOffered())) {
    // One key for every try, so OpenBot recognises a try whose answer was lost as the same upload.
    const key = idempotencyKey();
    return sendRetrying(() =>
      uploadConversationAttachment(
        organizationId(),
        channelId,
        { file, uploadGroup },
        { "Idempotency-Key": key },
        { fallback },
      ),
    );
  }
  const progress = trackUpload(file);
  try {
    return await uploadInParts({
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
  channelId,
  file,
  uploadGroup,
  fallback,
  progress,
}: UploadInput & {
  progress: ReturnType<typeof trackUpload>;
}): Promise<Attachment> {
  const { signal } = progress;
  const startKey = idempotencyKey();
  /*
   * Not stopped half way when the file is removed: the upload it starts is one only its answer
   * names, and it is stopped on the server just below once that answer is in.
   */
  const upload = await sendRetrying(() =>
    createAttachmentUpload(
      organizationId(),
      channelId,
      {
        name: file.name,
        sizeBytes: file.size,
        ...(uploadGroup === undefined ? {} : { uploadGroup }),
      },
      { "Idempotency-Key": startKey },
      { fallback },
    ),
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
            organizationId(),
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
      signal,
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
    return sendRetrying(() =>
      completeAttachmentUpload(
        organizationId(),
        upload.id,
        { "Idempotency-Key": key },
        { fallback },
      ),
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
    return attachment;
  } finally {
    if (!finished) {
      // Best effort: an upload nobody stops is removed when it expires.
      void cancelAttachmentUpload(organizationId(), upload.id, {
        "Idempotency-Key": idempotencyKey(),
      }).catch(() => undefined);
    }
  }
}
