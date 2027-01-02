/**
 * Written by scripts/generate-mobile-shared.ts from shared/assistant-import.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * AN IMPORT FROM ANOTHER ASSISTANT, AS BOTH APPS FOLLOW IT: one rule for the web app and OpenBot Mobile (copied there
 * by `bun run mobile:shared`). Whether an import is still going, how often a screen watching one asks again, and how
 * a stopped upload of the same file carries on: the import to carry on, and the parts still to send.
 *
 * Every status is the server's word (the API's `AssistantImport`), and a later OpenBot may add one: one this doesn't
 * know is still going, as the API asks.
 */

/** The statuses an import ends in. Every other one, known or not, is still on its way. */
const SETTLED = new Set(["imported", "failed"]);

/** Whether an import is still going: uploading, waiting to start, or being brought in. */
export function isRunning(one: { status: string }): boolean {
  return !SETTLED.has(one.status);
}

/** How often a screen with an import still going asks again, while the server brings it in. */
export const RUNNING_POLL_MS = 2000;

/** The statuses an import still takes parts in. */
export const TAKING_PARTS: ReadonlySet<string> = new Set([
  "waiting-for-file",
  "receiving",
  "ready",
]);

/** An unfinished import of this same file (its name and size), to carry on rather than start again. */
export function unfinishedImportOf<
  Import extends { status: string; sizeBytes: number; fileName?: string },
>(
  file: { name: string; size: number },
  earlier: readonly Import[],
): Import | undefined {
  return earlier.find(
    (one) =>
      TAKING_PARTS.has(one.status) &&
      one.sizeBytes === file.size &&
      one.fileName === file.name,
  );
}

/** The part numbers still to send, 1-based as the API numbers them. */
export function partsToSend(one: {
  partCount: number;
  receivedParts: readonly number[];
}): number[] {
  const arrived = new Set(one.receivedParts);
  const missing: number[] = [];
  for (let part = 1; part <= one.partCount; part += 1)
    if (!arrived.has(part)) missing.push(part);
  return missing;
}
