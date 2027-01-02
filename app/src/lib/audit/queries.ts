import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import type { AuditEvent } from "@/components/audit/audit-cells";
import { olderOpenBot } from "@/lib/account-deletion/queries";
import { everyPage } from "@/lib/api/every-page";
import {
  exportAuditEvents,
  getAuditEventVocabulary,
  listAuditEvents,
  listAuditVocabularyBots,
} from "@/lib/api/generated/audit-events/audit-events";
import type {
  AuditVocabulary as ApiAuditVocabulary,
  AuditVocabularyBot,
  ExportAuditEventsParams,
  ListAuditEventsParams,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

export const auditKeys = {
  all: ["audit-events"] as const,
  list: (search = "") => ["audit-events", "list", { search }] as const,
  vocabulary: ["audit-events", "vocabulary"] as const,
  vocabularyBots: (search = "") =>
    ["audit-events", "vocabulary", "bots", { search }] as const,
  everyVocabularyBot: ["audit-events", "vocabulary", "bots", "every"] as const,
};

/**
 * What a filter on the trail may name in this deployment: its Bots, the people the trail has, the
 * apps and tools it has seen, and the boundary rules, now and in the trail. The values a chip on
 * the Audit page is edited from, and the only ones the model may choose.
 */
export type AuditVocabulary = ApiAuditVocabulary;

/** How far back the chips' tool and rule menus count calls and refusals. */
export const VOCABULARY_WINDOW_DAYS = 90;

/**
 * The vocabulary the chips' menus read: its apps, tools and rules, with calls and refusals counted
 * over the last {@link VOCABULARY_WINDOW_DAYS} days, and without its Bots and people, which the Bot
 * and Person pickers page and search instead (`auditVocabularyBotPagesQueryOptions`, the members
 * list). In an organization of tens of thousands, the whole list was every Bot and the counts were
 * the whole trail, read every time a menu opened.
 *
 * An OpenBot older than these options ignores them and answers the whole vocabulary, Bots and people
 * included, which is what the chips fall back to there (`olderOpenBot` on the Bot picker's read).
 */
export function auditVocabularyQueryOptions() {
  return queryOptions({
    queryKey: auditKeys.vocabulary,
    queryFn: ({ signal }) =>
      getAuditEventVocabulary(
        organizationId(),
        {
          omit: "bots,people",
          since: new Date(
            Date.now() - VOCABULARY_WINDOW_DAYS * 86_400_000,
          ).toISOString(),
        },
        { signal, fallback: "Couldn't load the filters" },
      ),
  });
}

/** One page of the Bots an audit filter can name, each with whose it is. */
export type AuditVocabularyBotPage = {
  bots: AuditVocabularyBot[];
  nextCursor: string | null;
};
export type { AuditVocabularyBot };

/**
 * The Bots the Bot filter can name, a page at a time, searched by the server by the Bot's name and
 * by its owner's name or address (listAuditVocabularyBots). A cursor belongs to the search that made
 * it, which is why each search is its own entry. An OpenBot older than this answers 404, and the
 * chips then read the whole vocabulary as before.
 */
export function auditVocabularyBotPagesQueryOptions(search = "") {
  return infiniteQueryOptions({
    queryKey: auditKeys.vocabularyBots(search),
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }): Promise<AuditVocabularyBotPage> => {
      const page = await listAuditVocabularyBots(
        organizationId(),
        {
          ...(search ? { search } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal, fallback: "Couldn't load the Bots. Try again in a moment." },
      );
      return { bots: page.bots, nextCursor: page.nextCursor };
    },
    getNextPageParam: (page: AuditVocabularyBotPage) =>
      page.nextCursor ?? undefined,
    // A picker opened again a moment later, or the same words typed again, is answered from what came.
    staleTime: 30_000,
    // A 404 is the answer from an older OpenBot, not a failure to try again.
    retry: (count, error) => !olderOpenBot(error) && count < 2,
  });
}

export function everyAuditVocabularyBotQueryOptions() {
  return queryOptions({
    queryKey: auditKeys.everyVocabularyBot,
    queryFn: ({ signal }) =>
      everyPage(async (cursor) => {
        const page = await listAuditVocabularyBots(
          organizationId(),
          cursor ? { cursor } : {},
          {
            signal,
            fallback: "Couldn't load the Bots. Try again in a moment.",
          },
        );
        return { items: page.bots, nextCursor: page.nextCursor };
      }),
    retry: (count, error) => !olderOpenBot(error) && count < 2,
  });
}

/** One page of the trail, newest first. */
export type AuditEventsPage = {
  events: AuditEvent[];
  /** Where the next, older page starts. Absent on the last page. */
  nextCursor?: string;
};

/** The filters the API's audit operations take, each one a query parameter of the same name. */
const FILTERS = [
  "eventType",
  "excludeEventType",
  "excludeCalls",
  "changeOutcome",
  "actorUserId",
  "initiatorKind",
  "credentialKind",
  "targetType",
  "targetId",
  "bot",
  "app",
  "tool",
  "effect",
  "intent",
  "rule",
  "from",
  "to",
  // What was typed in the search box, where the server searches the trail (`auditSearch`).
  "search",
  // The personal edition's Outcome, Started by and Bot filters, where the server takes them (`auditFacets`).
  "outcome",
  "startedBy",
  "noBot",
] as const satisfies readonly (keyof ExportAuditEventsParams)[];

/**
 * A view's query (`search`, empty or `?eventType=...`) as the API's filters.
 *
 * The page builds its views as query strings, the way the trail has always been asked. Paging and
 * `format` are not filters, so they are dropped: the list pages by its own cursor, and the export is
 * an operation of its own.
 */
export function auditFilterParams(search = ""): ExportAuditEventsParams {
  const query = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  const params: Record<string, string | boolean> = {};
  for (const name of FILTERS) {
    const value = query.get(name);
    if (value === null) continue;
    // The one filter that is a yes or no.
    params[name] = name === "noBot" ? value === "true" : value;
  }
  return params as ExportAuditEventsParams;
}

/**
 * The trail for one view (`search`, e.g. `?eventType=...`), a page at a time.
 *
 * Paged because the trail only grows. This used to ask once and never follow `nextCursor`, so the
 * page showed the newest 50 events, called them the whole trail, and had no way to reach the rest.
 */
export function auditEventsQueryOptions(search = "") {
  return infiniteQueryOptions({
    queryKey: auditKeys.list(search),
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }): Promise<AuditEventsPage> => {
      const params: ListAuditEventsParams = {
        ...auditFilterParams(search),
        ...(pageParam ? { cursor: pageParam } : {}),
      };
      const page = await listAuditEvents(organizationId(), params, {
        signal,
        fallback: "Could not load audit events",
      });
      return {
        events: page.auditEvents,
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      };
    },
    getNextPageParam: (page: AuditEventsPage) => page.nextCursor || undefined,
  });
}

/** The CSV behind the Audit page's Export button, and how much of what matched it holds. */
export type AuditExport = {
  csv: string;
  /** Set when more events matched than the file holds: the number it holds. */
  truncatedAt?: number;
};

/**
 * The same filtered query as the table, as one file, so the file and the table agree. The server
 * walks every matching page up to its cap, so this is one request however many pages match.
 */
export async function exportAuditTrail(search = ""): Promise<AuditExport> {
  let truncatedAt: number | undefined;
  const csv = await exportAuditEvents(
    organizationId(),
    auditFilterParams(search),
    {
      fallback: "Couldn't export these events. Try again.",
      onResponse: (response) => {
        const held = Number(response.headers.get("openbot-export-truncated"));
        if (Number.isInteger(held) && held > 0) truncatedAt = held;
      },
    },
  );
  return { csv, ...(truncatedAt === undefined ? {} : { truncatedAt }) };
}
