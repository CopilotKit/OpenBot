import { queryOptions } from "@tanstack/react-query";
import { everyPage } from "@/lib/api/every-page";
import {
  getAssistantImport,
  getImportReminder,
  listAssistantImports,
} from "@/lib/api/generated/imports/imports";
import type {
  AssistantImport,
  ImportReminder,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { AFTER_FIRST_CONTENT } from "@/lib/request-lanes";

/**
 * IMPORTS FROM OTHER ASSISTANTS: a person's ChatGPT, Claude or Grok export, uploaded a part at a
 * time and brought in by the server in the background (`createAssistantImport` and the rest).
 *
 * An import is the API's `AssistantImport`. Its status is the server's word, and a later OpenBot may
 * add one: `isRunning` reads one it doesn't know as still going.
 */
export type { AssistantImport, ImportReminder };

export const importKeys = {
  all: ["imports"] as const,
  list: () => ["imports", "list"] as const,
  detail: (importId: string) => ["imports", "detail", importId] as const,
  reminder: () => ["imports", "reminder"] as const,
};

/** The statuses an import ends in. Every other one, known or not, is still on its way. */
const SETTLED = new Set(["imported", "failed"]);

/** Whether an import is still going: uploading, waiting to start, or being brought in. */
export function isRunning(one: Pick<AssistantImport, "status">): boolean {
  return !SETTLED.has(one.status);
}

/** How often a screen with an import still going asks again, while the server brings it in. */
export const RUNNING_POLL_MS = 2000;

/** The person's imports, newest first, every page of them. Asked again while one is running. */
export function importListQueryOptions() {
  return queryOptions({
    queryKey: importKeys.list(),
    queryFn: ({ signal }): Promise<AssistantImport[]> =>
      everyPage(async (cursor) => {
        const page = await listAssistantImports(
          organizationId(),
          { limit: 100, ...(cursor ? { cursor } : {}) },
          { signal, fallback: "Couldn't load your imports." },
        );
        return { items: page.items, nextCursor: page.nextCursor ?? null };
      }),
    refetchInterval: (query) =>
      query.state.data?.some(isRunning) ? RUNNING_POLL_MS : false,
    // After what a screen shows, unless it is the imports' own (lib/request-lanes.ts).
    meta: AFTER_FIRST_CONTENT,
  });
}

/** One import, asked again while it runs, so its progress moves and its summary arrives. */
export function importQueryOptions(importId: string) {
  return queryOptions({
    queryKey: importKeys.detail(importId),
    queryFn: ({ signal }): Promise<AssistantImport> =>
      getAssistantImport(organizationId(), importId, {
        signal,
        fallback: "Couldn't load this import.",
      }),
    refetchInterval: (query) =>
      query.state.data && isRunning(query.state.data) ? RUNNING_POLL_MS : false,
  });
}

/** Whether OpenBot reminds the person to import a fresh export, and which sources are due now. */
export function importReminderQueryOptions() {
  return queryOptions({
    queryKey: importKeys.reminder(),
    queryFn: ({ signal }): Promise<ImportReminder> =>
      getImportReminder(organizationId(), {
        signal,
        fallback: "Couldn't load your import reminder.",
      }),
    // After what a screen shows: a reminder can come a moment later (lib/request-lanes.ts).
    meta: AFTER_FIRST_CONTENT,
  });
}
