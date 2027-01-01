import type { AssistantImport } from "../api/generated/model";
import { TAKING_PARTS } from "./words";

/**
 * How a stopped upload carries on (./upload.ts), as the web app's does (app/src/lib/imports/upload.ts): which parts are
 * still to go, the import of the same file to carry on, and the key that makes the same file pressed again the same
 * import. Imports nothing of the phone's packages, so its rules are tested on their own.
 */

/** The picked file, as an upload reads it: its name, size and any range of its bytes. */
export type ExportFile = {
  name: string;
  size: number;
  read: (start: number, end: number) => Promise<Uint8Array>;
};

/**
 * The key of a file's import: its name, size and where it is from. The same file pressed again gives the same key,
 * so the server answers with the import it made then, never a second one. The web app's `idempotencyKeyFor`.
 */
export function importKeyOf(
  file: Pick<ExportFile, "name" | "size">,
  source: string,
): string {
  const text = ["assistant-import", source, file.name, file.size]
    .map(String)
    .join("\u001f");
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  let low = 0xcbf29ce484222325n;
  let high = 0x84222325cbf29ce4n;
  for (let index = 0; index < text.length; index += 1) {
    const code = BigInt(text.charCodeAt(index));
    low = ((low ^ code) * prime) & mask;
    high = ((high ^ (code + 0x9en)) * prime) & mask;
  }
  return `${high.toString(16).padStart(16, "0")}${low.toString(16).padStart(16, "0")}`;
}

/** An unfinished import of this same file, to carry on rather than start again. */
export function unfinishedImportOf(
  file: Pick<ExportFile, "name" | "size">,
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
