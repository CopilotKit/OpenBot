import type { AssistantImport } from "../api/generated/model";
import { shortDate } from "../when";
import { fileSize } from "./words";

/**
 * The line under an import's title (./import-result.tsx): who added which file, how big, and on what day, the year
 * only for another year. The web app's import screen says it by its own rule (app/src/lib/imports/words.ts
 * `importDescription`), which mobile/tests/import-line-parity.test.ts holds this to.
 */
export function importDescription(
  one: Pick<AssistantImport, "fileName" | "sizeBytes" | "createdAt">,
  now: Date = new Date(),
): string {
  const day = shortDate(one.createdAt, now);
  return one.fileName
    ? `You added ${one.fileName} (${fileSize(one.sizeBytes)}) on ${day}.`
    : `You added this file on ${day}.`;
}
