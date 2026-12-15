import { fullJitter } from "@openbot/shared/retry-wait";
import {
  createAssistantImport,
  getAssistantImport,
  startAssistantImport,
  uploadAssistantImportPart,
} from "@/lib/api/generated/imports/imports";
import type {
  AssistantImport,
  ImportSourceInput,
} from "@/lib/api/generated/model";
import {
  idempotencyKey,
  idempotencyKeyFor,
  organizationId,
} from "@/lib/api/request";
import { ClientError } from "@/lib/client";

/**
 * SENDING AN EXPORT, A PART AT A TIME.
 *
 * An export can be gigabytes. The server says how big each part is (`partBytes`, 32 MiB) and which
 * have arrived (`receivedParts`), so the file goes as numbered slices, a few at once, each retried by
 * itself when the connection drops. That is how S3 multipart, Google Cloud Storage's resumable
 * uploads and tus all do it: fixed parts, and on resuming, ask what arrived and send the rest.
 *
 * Picking the same file again carries on where it stopped: an unfinished import of a file with the
 * same name and size is resumed, its arrived parts skipped. When every part is in, the import starts
 * and the server brings it in by itself; the page can close.
 */

/** How many parts go at once. Enough to fill a connection, few enough to keep each part quick. */
const AT_ONCE = 3;
/** How many times one part is tried before the upload stops and says so. */
const TRIES = 4;

const FALLBACK = "Couldn't upload your file. Try again.";

/** The statuses an import is still taking parts in. */
const TAKING_PARTS = new Set(["waiting-for-file", "receiving", "ready"]);

export type ExportUpload = {
  file: File;
  /** Where the file is from, when the screen knows. Left out, the server tells from the file. */
  source?: ImportSourceInput;
  /** The person's imports as last read, to find one of this file to carry on. */
  earlier?: readonly AssistantImport[];
  /** Told how many of the file's bytes have arrived, as they go. */
  onProgress?: (sentBytes: number, totalBytes: number) => void;
  signal?: AbortSignal;
  /**
   * The import's Idempotency-Key, the same for every press of the same file (`importKeyOf`): the
   * file pressed again, or dropped in another tab, is the one import, never a second.
   */
  key?: string;
};

/**
 * The key of a file's import: the files as they were picked (name, size, when each was last
 * changed) and where they are from. The same files pressed again, in this tab or another, give the
 * same key; a newer export of the same name is another file.
 */
export function importKeyOf(
  files: readonly Pick<File, "name" | "size" | "lastModified">[],
  source: string | undefined,
): string {
  return idempotencyKeyFor(
    "assistant-import",
    source ?? "",
    ...files.flatMap((file) => [file.name, file.size, file.lastModified]),
  );
}

/** An unfinished import of this same file, to carry on rather than start again. */
export function unfinishedImportOf(
  file: Pick<File, "name" | "size">,
  earlier: readonly AssistantImport[],
): AssistantImport | undefined {
  return earlier.find(
    (one) =>
      TAKING_PARTS.has(one.status) &&
      one.sizeBytes === file.size &&
      one.fileName === file.name,
  );
}

/** The part numbers still to send, 1-based as the API numbers them. */
export function partsToSend(
  one: Pick<AssistantImport, "partCount" | "receivedParts">,
): number[] {
  const arrived = new Set(one.receivedParts);
  const missing: number[] = [];
  for (let part = 1; part <= one.partCount; part += 1)
    if (!arrived.has(part)) missing.push(part);
  return missing;
}

/** The bytes one part holds: `partBytes`, and what is left for the last. */
function partRange(
  one: Pick<AssistantImport, "partBytes" | "sizeBytes">,
  part: number,
): [number, number] {
  const start = (part - 1) * one.partBytes;
  return [start, Math.min(start + one.partBytes, one.sizeBytes)];
}

/** Waits, unless the caller gives up first. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/**
 * Whether a part's failure is worth sending it again: no answer at all, a server error, or the
 * server asking to be left a moment (429). A refusal of the part itself is final.
 */
function worthAnotherTry(error: unknown): boolean {
  if (error instanceof ClientError)
    return error.status === 429 || error.status >= 500;
  return error instanceof TypeError;
}

/**
 * Sends a file to a new import, or carries on an unfinished one of the same file, then starts it.
 * Answers the import as the server has it once it started.
 */
export async function uploadExport(
  upload: ExportUpload,
): Promise<AssistantImport> {
  try {
    return await sendExport(upload);
  } catch (error) {
    /*
     * The import this file's key made before is gone (deleted since, or expired): the key would
     * only ever answer with it, so the file starts a new import under a key of its own.
     */
    if (
      upload.key &&
      error instanceof ClientError &&
      error.code === "ASSISTANT_IMPORT_NOT_FOUND"
    )
      return sendExport({ ...upload, key: undefined, earlier: [] });
    throw error;
  }
}

async function sendExport({
  file,
  source,
  earlier = [],
  onProgress,
  signal,
  key,
}: ExportUpload): Promise<AssistantImport> {
  const organization = organizationId();
  const unfinished = unfinishedImportOf(file, earlier);
  /*
   * Carrying on, the server is asked which parts it has now, as tus asks for the offset before it
   * resumes: the list read earlier can be older than the parts that arrived since.
   */
  const current = unfinished
    ? await getAssistantImport(organization, unfinished.id, {
        signal,
        fallback: FALLBACK,
      }).catch((error: unknown) => {
        // Gone since (it expired): the file starts a new import.
        if (error instanceof ClientError && error.status === 404)
          return undefined;
        throw error;
      })
    : undefined;
  // Started since, from another tab: the file is in already.
  if (current && !TAKING_PARTS.has(current.status)) return current;
  let replayed = false;
  const made =
    current ??
    (await createAssistantImport(
      organization,
      {
        sizeBytes: file.size,
        fileName: file.name,
        ...(source ? { source } : {}),
      },
      { "Idempotency-Key": key ?? idempotencyKey() },
      {
        signal,
        fallback: FALLBACK,
        onResponse: (response) => {
          replayed = response.headers.get("idempotent-replayed") === "true";
        },
      },
    ));
  /*
   * The same file pressed before (this tab or another): the server answered with the import it made
   * then, as it was then. Where it has got since is asked, so arrived parts aren't sent again, and
   * an import already started is the answer.
   */
  const created = replayed
    ? await getAssistantImport(organization, made.id, {
        signal,
        fallback: FALLBACK,
      })
    : made;
  if (replayed && !TAKING_PARTS.has(created.status)) return created;

  /*
   * One part failing for good stops the whole upload: the parts still going are given up, and none
   * is started, so nothing reports progress after the failure is said. The parts that arrived stay,
   * and the same file carries on from them (S3 multipart and tus stop the same way).
   */
  const stop = new AbortController();
  const stopWithCaller = () => stop.abort(signal?.reason);
  if (signal?.aborted) stopWithCaller();
  signal?.addEventListener("abort", stopWithCaller, { once: true });

  const missing = partsToSend(created);
  // What has arrived: the parts the server had, and of the rest, as much as has gone out of each.
  const going = new Map<number, number>();
  let arrived = created.receivedParts.reduce((total, part) => {
    const [start, end] = partRange(created, part);
    return total + (end - start);
  }, 0);
  const tell = () => {
    if (stop.signal.aborted) return;
    let sending = 0;
    for (const bytes of going.values()) sending += bytes;
    onProgress?.(Math.min(arrived + sending, file.size), file.size);
  };
  tell();

  const sendPart = async (part: number) => {
    const [start, end] = partRange(created, part);
    const body = file.slice(start, end);
    for (let attempt = 1; ; attempt += 1) {
      try {
        going.set(part, 0);
        await uploadAssistantImportPart(
          organization,
          created.id,
          part,
          body,
          { "Idempotency-Key": idempotencyKey() },
          {
            signal: stop.signal,
            fallback: FALLBACK,
            onUploadProgress: (sent) => {
              going.set(part, Math.min(sent, end - start));
              tell();
            },
          },
        );
        going.delete(part);
        arrived += end - start;
        tell();
        return;
      } catch (error) {
        going.delete(part);
        tell();
        if (stop.signal.aborted || attempt >= TRIES || !worthAnotherTry(error))
          throw error;
        const asked =
          error instanceof ClientError ? error.retryAfterMs : undefined;
        // The server's Retry-After as it is, else a random time up to 1, 2, 4 s: parts a drop
        // failed together don't all go again in the same second.
        await pause(
          asked ?? fullJitter(1000 * 2 ** (attempt - 1)),
          stop.signal,
        );
      }
    }
  };

  // A few parts at once: each sender takes the next part still to go until none are left.
  const queue = [...missing];
  let failure: { error: unknown } | null = null;
  const sender = async () => {
    while (!stop.signal.aborted) {
      const part = queue.shift();
      if (part === undefined) return;
      try {
        await sendPart(part);
      } catch (error) {
        // The first failure is the one said; the others are only the parts it stopped.
        failure ??= { error };
        stop.abort(error);
      }
    }
  };
  // Every sender has finished before this goes on, so none tells progress after a failure.
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, queue.length) }, sender),
  );
  signal?.removeEventListener("abort", stopWithCaller);
  if (failure) throw (failure as { error: unknown }).error;
  if (stop.signal.aborted) throw signal?.reason;

  try {
    return await startAssistantImport(
      organization,
      created.id,
      { "Idempotency-Key": idempotencyKey() },
      { signal, fallback: "Couldn't start the import. Try again." },
    );
  } catch (error) {
    // Started already (by this same file in another tab, say): it is going, which is the answer.
    if (
      error instanceof ClientError &&
      error.code === "ASSISTANT_IMPORT_STARTED"
    )
      return getAssistantImport(organization, created.id, {
        signal,
        fallback: FALLBACK,
      });
    throw error;
  }
}
