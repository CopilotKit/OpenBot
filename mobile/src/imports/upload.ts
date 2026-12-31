import { ApiError, ORGANIZATION_ID } from "../api";
import {
  createAssistantImport,
  getAssistantImport,
  startAssistantImport,
  uploadAssistantImportPart,
} from "../api/generated/imports/imports";
import type {
  AssistantImport,
  ImportSourceInput,
} from "../api/generated/model";
import { fullJitter } from "../shared-copy/retry-wait";
import {
  type ExportFile,
  importKeyOf,
  partsToSend,
  unfinishedImportOf,
} from "./resume";
import { TAKING_PARTS } from "./words";

export type { ExportFile } from "./resume";

/**
 * SENDING AN EXPORT FROM THE PHONE, A PART AT A TIME, as the web app sends one (app/src/lib/imports/upload.ts).
 *
 * An export can be gigabytes. The server says how big each part is (`partBytes`) and which have arrived
 * (`receivedParts`), so the file goes as numbered slices, each retried by itself when the connection drops: S3
 * multipart, Google Cloud Storage's resumable uploads and tus all do it this way. Picking the same file again carries
 * on where it stopped: an unfinished import of a file with the same name and size is asked which parts it has, and
 * only the rest go. When every part is in, the import starts and the server brings it in by itself; the phone can
 * leave the screen.
 *
 * The phone reads each part off the picked file as it goes (`ExportFile.read`), so a large export is never held in
 * memory whole. Two parts go at once, one fewer than the web app: each part is held in memory while it goes.
 */

export type ExportUpload = {
  file: ExportFile;
  source: ImportSourceInput;
  /** The person's imports as last read, to find one of this file to carry on. */
  earlier?: readonly AssistantImport[];
  /** Told how many of the file's bytes have arrived, as each part does. */
  onProgress?: (sentBytes: number, totalBytes: number) => void;
  signal?: AbortSignal;
};

/** How many parts go at once. */
const AT_ONCE = 2;
/** How many times one part is tried before the upload stops and says so. */
const TRIES = 4;

/** The bytes one part holds: `partBytes`, and what is left for the last. */
function partRange(
  one: Pick<AssistantImport, "partBytes" | "sizeBytes">,
  part: number,
): [number, number] {
  const start = (part - 1) * one.partBytes;
  return [start, Math.min(start + one.partBytes, one.sizeBytes)];
}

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
 * Whether a part's failure is worth sending it again: no answer at all, a server error, or the server asking to be
 * left a moment (429). A refusal of the part itself is final.
 */
function worthAnotherTry(error: unknown): boolean {
  if (error instanceof ApiError)
    return error.status === 429 || error.status >= 500;
  return error instanceof TypeError;
}

const read = (id: string, signal?: AbortSignal) =>
  getAssistantImport(ORGANIZATION_ID, id, signal ? { signal } : {});

/**
 * Sends a file to a new import, or carries on an unfinished one of the same file, then starts it. Answers the import
 * as the server has it once it started.
 */
export async function uploadExport(
  upload: ExportUpload,
): Promise<AssistantImport> {
  try {
    return await sendExport(upload, true);
  } catch (error) {
    // The import this file's key made before is gone (deleted since, or expired): the file starts a new import.
    if (
      error instanceof ApiError &&
      error.code === "ASSISTANT_IMPORT_NOT_FOUND"
    )
      return sendExport({ ...upload, earlier: [] }, false);
    throw error;
  }
}

async function sendExport(
  { file, source, earlier = [], onProgress, signal }: ExportUpload,
  keyed: boolean,
): Promise<AssistantImport> {
  const unfinished = unfinishedImportOf(file, earlier);
  // Carrying on, the server is asked which parts it has now: the list read earlier can be older than that.
  const current = unfinished
    ? await read(unfinished.id, signal).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 404) return undefined;
        throw error;
      })
    : undefined;
  // Started since, from another device: the file is in already.
  if (current && !TAKING_PARTS.has(current.status)) return current;
  let created = current;
  if (!created) {
    const made = await createAssistantImport(
      ORGANIZATION_ID,
      { sizeBytes: file.size, fileName: file.name, source },
      {
        headers: {
          "Idempotency-Key": keyed
            ? importKeyOf(file, source)
            : `${importKeyOf(file, source).slice(0, 32)}-${Date.now()}`,
        },
        ...(signal ? { signal } : {}),
      },
    );
    /*
     * The same file pressed before answers with the import made then, as it was then. Where it has got since is asked,
     * so arrived parts aren't sent again, and an import already started is the answer.
     */
    created = keyed ? await read(made.id, signal) : made;
    if (!TAKING_PARTS.has(created.status)) return created;
  }
  const one = created;

  /*
   * One part failing for good stops the whole upload: the parts still going are given up and none is started, so
   * nothing reports progress after the failure is said. The parts that arrived stay, and the same file carries on
   * from them.
   */
  const stop = new AbortController();
  const stopWithCaller = () => stop.abort(signal?.reason);
  if (signal?.aborted) stopWithCaller();
  signal?.addEventListener("abort", stopWithCaller, { once: true });

  let arrived = one.receivedParts.reduce((total, part) => {
    const [start, end] = partRange(one, part);
    return total + (end - start);
  }, 0);
  const tell = () => {
    if (!stop.signal.aborted)
      onProgress?.(Math.min(arrived, file.size), file.size);
  };
  tell();

  const sendPart = async (part: number) => {
    const [start, end] = partRange(one, part);
    const body = await file.read(start, end);
    for (let attempt = 1; ; attempt += 1) {
      try {
        await uploadAssistantImportPart(
          ORGANIZATION_ID,
          one.id,
          part,
          // The generated call types the body as a Blob; React Native's fetch sends the part's bytes as they are.
          body as unknown as Blob,
          { signal: stop.signal },
        );
        arrived += end - start;
        tell();
        return;
      } catch (error) {
        if (stop.signal.aborted || attempt >= TRIES || !worthAnotherTry(error))
          throw error;
        const asked =
          error instanceof ApiError ? error.retryAfterMs : undefined;
        // The server's Retry-After as it is, else a random time up to 1, 2, 4 s.
        await pause(
          asked ?? fullJitter(1000 * 2 ** (attempt - 1)),
          stop.signal,
        );
      }
    }
  };

  const queue = partsToSend(one);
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
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, queue.length) }, sender),
  );
  signal?.removeEventListener("abort", stopWithCaller);
  if (failure) throw (failure as { error: unknown }).error;
  if (stop.signal.aborted) throw signal?.reason;

  try {
    return await startAssistantImport(
      ORGANIZATION_ID,
      one.id,
      signal ? { signal } : {},
    );
  } catch (error) {
    // Started already (by this same file on another device): it is going, which is the answer.
    if (error instanceof ApiError && error.code === "ASSISTANT_IMPORT_STARTED")
      return read(one.id, signal);
    throw error;
  }
}
