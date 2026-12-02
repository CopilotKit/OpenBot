import type { ArtifactExportFormat } from "@openbot/shared/artifacts/export-formats";
import {
  createArtifactExport,
  getArtifactExport,
  getDownloadArtifactExportUrl,
} from "@/lib/api/generated/artifact-exports/artifact-exports";
import type { ArtifactExport } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";

const FALLBACK = "Couldn't make that file. Try again in a moment.";

/** How often a file still being made is asked about, and for how long before giving up. */
const POLL_MS = 1000;
const GIVE_UP_MS = 3 * 60_000;

/** A file that is ready: its name and the address the browser downloads it from. */
export type ReadyExport = { fileName: string; address: string };

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });

/**
 * Makes one version of an artifact into a file of a format (createArtifactExport), waits while the
 * server makes it (getArtifactExport), and answers where to download it. A version never changes,
 * so a file already made for it is ready at once. One that couldn't be made throws the server's own
 * sentence.
 *
 * A plain function, not a cached read: each press of a format in the Download menu is one request
 * for one file, and the answer is the file, not state for a screen.
 */
export async function makeArtifactFile(options: {
  artifactId: string;
  version: number;
  format: ArtifactExportFormat;
  signal?: AbortSignal;
}): Promise<ReadyExport> {
  const org = organizationId();
  let made: ArtifactExport = await createArtifactExport(
    org,
    options.artifactId,
    { format: options.format, version: options.version },
    { "Idempotency-Key": idempotencyKey() },
    { fallback: FALLBACK, signal: options.signal },
  );
  const started = Date.now();
  // A status this app doesn't know is read as still being made, as the API asks.
  while (made.status !== "ready" && made.status !== "failed") {
    if (Date.now() - started > GIVE_UP_MS)
      throw new Error("Making that file is taking too long. Try again later.");
    await wait(POLL_MS, options.signal);
    made = await getArtifactExport(org, options.artifactId, made.id, {
      fallback: FALLBACK,
      signal: options.signal,
    });
  }
  if (made.status === "failed") throw new Error(made.error ?? FALLBACK);
  return {
    fileName: made.fileName ?? `${options.artifactId}.${options.format}`,
    address: getDownloadArtifactExportUrl(org, options.artifactId, made.id),
  };
}

/**
 * Hands a ready file to the browser to save, as a link pressed with the session's cookie: the server
 * answers it as an attachment with its own name.
 */
export function saveReadyExport(file: ReadyExport, doc: Document = document) {
  const link = doc.createElement("a");
  link.href = file.address;
  link.download = file.fileName;
  link.rel = "noopener";
  doc.body.append(link);
  link.click();
  link.remove();
}
