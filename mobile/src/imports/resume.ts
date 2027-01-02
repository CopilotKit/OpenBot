/**
 * How a stopped upload carries on (./upload.ts), as the web app's does (app/src/lib/imports/upload.ts): which parts are
 * still to go and the import of the same file to carry on, by the one rule both apps read
 * (shared/assistant-import.ts), and the phone's own key that makes the same file pressed again the same import.
 * Imports nothing of the phone's packages, so its rules are tested on their own.
 */
export {
  partsToSend,
  unfinishedImportOf,
} from "../shared-copy/assistant-import";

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
