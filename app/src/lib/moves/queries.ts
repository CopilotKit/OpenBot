import { queryOptions } from "@tanstack/react-query";
import { everyPage } from "@/lib/api/every-page";
import { listAssistantImports } from "@/lib/api/generated/imports/imports";
import type { AssistantImport, Import } from "@/lib/api/generated/model";
import { listImports } from "@/lib/api/generated/moving-to-openbot-cloud/moving-to-openbot-cloud";
import { organizationId } from "@/lib/api/request";
import { asksOrganization } from "@/lib/auth/held-out";
import { ClientError } from "@/lib/client";
import { AFTER_FIRST_CONTENT, afterFirstContent } from "@/lib/request-lanes";

export const moveKeys = {
  all: ["moves"] as const,
  imports: () => ["moves", "imports"] as const,
  importsIn: (organizationId: string) =>
    ["moves", "imports-in", organizationId] as const,
  /** The apps the person's imports from other assistants left to connect. */
  importedApps: () => ["moves", "imported-apps"] as const,
};

/**
 * The apps the person's imports from other assistants (ChatGPT, Claude, Grok) listed to connect
 * again, every finished import's, newest import first (listAssistantImports).
 *
 * Every OpenBot takes an import, but one from before imports answers not found: read as none, an
 * answer and not an error. Any other failure is an error.
 */
export function importedAppsQueryOptions() {
  return queryOptions({
    queryKey: moveKeys.importedApps(),
    queryFn: async ({ signal }): Promise<AssistantImport[]> => {
      try {
        return await everyPage(async (cursor) => {
          const page = await listAssistantImports(
            organizationId(),
            { limit: 100, ...(cursor ? { cursor } : {}) },
            {
              signal,
              fallback: "Couldn't load the connectors from your imports.",
            },
          );
          return { items: page.items, nextCursor: page.nextCursor ?? null };
        });
      } catch (error) {
        if (error instanceof ClientError && error.status === 404) return [];
        throw error;
      }
    },
    // After what a screen shows (lib/request-lanes.ts).
    meta: AFTER_FIRST_CONTENT,
  });
}

/** Every page of the person's own moves into one organization, newest first. */
async function everyImportIn(
  organizationId: string,
  signal: AbortSignal,
): Promise<Import[]> {
  try {
    return await everyPage(async (cursor) => {
      const page = await listImports(
        organizationId,
        { limit: 100, ...(cursor ? { cursor } : {}) },
        { signal, fallback: "Couldn't load your moves to OpenBot Cloud." },
      );
      return { items: page.items, nextCursor: page.nextCursor };
    });
  } catch (error) {
    if (error instanceof ClientError && error.status === 404) return [];
    throw error;
  }
}

/**
 * The person's own moves into another of their organizations than the one they work in, by the
 * same rules as `importListQueryOptions`. A move goes into the organization the person's sign-in
 * named at the time, which need not be the one this browser works in.
 */
export function importListInQueryOptions(organizationId: string) {
  // After what a screen shows (lib/request-lanes.ts).
  return queryOptions(
    afterFirstContent({
      queryKey: moveKeys.importsIn(organizationId),
      queryFn: ({ signal }) => everyImportIn(organizationId, signal),
      ...asksOrganization(organizationId),
    }),
  );
}

/**
 * The person's own moves into this organization (listImports), newest first, every page.
 *
 * Only OpenBot Cloud takes a move. Any other OpenBot answers not found (`MOVE_UNAVAILABLE`), and an
 * OpenBot from before moving has no such address at all: both mean there is no move here, so both
 * are read as none, which is an answer and not an error. Any other failure is an error.
 */
export function importListQueryOptions() {
  return queryOptions({
    queryKey: moveKeys.imports(),
    queryFn: ({ signal }) => everyImportIn(organizationId(), signal),
    // After what a screen shows (lib/request-lanes.ts).
    meta: AFTER_FIRST_CONTENT,
  });
}
