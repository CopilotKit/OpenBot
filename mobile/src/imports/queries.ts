import { everyPage, ORGANIZATION_ID } from "../api";
import {
  getAssistantImport,
  getImportReminder,
  listAssistantImports,
  updateImportReminder,
} from "../api/generated/imports/imports";
import type { AssistantImport, ImportReminder } from "../api/generated/model";
import { queryClient } from "../query-client";
import { pollJitter } from "../shared-copy/retry-wait";
import { isRunning } from "./words";

/**
 * The phone's reads of the person's imports, the same reads the web app's Import screens make
 * (app/src/lib/imports/queries.ts): the imports made so far, one import, and the reminder to import again.
 *
 * The server says nothing on the socket about an import, so a screen with one still going asks again on a pace while
 * it is open, as the web app does, spread so phones that opened together drift apart; and stops the moment it ends.
 */

export const importKeys = {
  all: ["imports"] as const,
  list: () => ["imports", "list"] as const,
  detail: (importId: string) => ["imports", "detail", importId] as const,
  reminder: () => ["imports", "reminder"] as const,
};

/** How often a screen with an import still going asks again. */
export const RUNNING_POLL_MS = 2000;

/** The pace to ask again at: while `one` runs, every couple of seconds, spread; otherwise never. */
export function pollWhileRunning(
  one: AssistantImport | AssistantImport[] | undefined,
): number | false {
  const running = Array.isArray(one)
    ? one.some(isRunning)
    : one && isRunning(one);
  return running ? pollJitter(RUNNING_POLL_MS) : false;
}

/** The person's imports, newest first, every page of them. */
export function readImports(): Promise<AssistantImport[]> {
  return everyPage(
    (page) => listAssistantImports(ORGANIZATION_ID, page),
    (page) => page.items,
  );
}

/** One import, as the server has it now. */
export function readImport(importId: string): Promise<AssistantImport> {
  return getAssistantImport(ORGANIZATION_ID, importId);
}

/** Whether OpenBot reminds the person to import a fresh export, and which sources are due. */
export function readImportReminder(): Promise<ImportReminder> {
  return getImportReminder(ORGANIZATION_ID);
}

/**
 * Turn the reminder on or off. Shown at once, and put back as it was when the server refuses; the server's answer is
 * kept once it comes.
 */
export async function setImportReminder(enabled: boolean): Promise<void> {
  const key = importKeys.reminder();
  const before = queryClient.getQueryData<ImportReminder>(key);
  await queryClient.cancelQueries({ queryKey: key });
  if (before) queryClient.setQueryData(key, { ...before, enabled });
  try {
    queryClient.setQueryData(
      key,
      await updateImportReminder(ORGANIZATION_ID, { enabled }),
    );
  } catch (error) {
    if (before) queryClient.setQueryData(key, before);
    throw error;
  }
}

/**
 * An import finished while a screen watched it: the conversations, Bots, memory and the rest it brought are read
 * again, and so are the person's imports and the reminder (an import puts its source's reminder off again).
 */
export async function importFinished(): Promise<void> {
  await queryClient.invalidateQueries();
}
