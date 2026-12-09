/**
 * Searching the wider directory of apps (Composio's or Arcade's) a page at a time, as Connections' search shows it.
 * Apart from ./directory.ts, which presses on an app and needs the phone's router and browser, so it can be tested
 * without them.
 */
import { ORGANIZATION_ID } from "./api";
import { listAppDirectory } from "./api/generated/apps/apps";
import type { DirectoryAppEntry } from "./api/generated/model";
import type { LoadPages } from "./load-pages";

/** How many directory apps a page of Connections' search holds. */
export const DIRECTORY_SEARCH_PAGE = 20;

/**
 * The directory apps matching a search, as Connections' search shows them: a page at a time, the next only as the
 * person asks, none already added. Each page is a request to the directory's vendor, so it never reads them all.
 */
export function directorySearch(term: string): LoadPages<DirectoryAppEntry> {
  return {
    queryKey: ["directory", "search", term],
    pageSize: DIRECTORY_SEARCH_PAGE,
    readPage: async ({ limit, cursor }) => {
      const page = await listAppDirectory(ORGANIZATION_ID, {
        source: "directory",
        search: term,
        limit,
        ...(cursor ? { cursor } : {}),
      });
      return {
        items: page.entries.filter(
          (entry): entry is DirectoryAppEntry => entry.source === "directory",
        ),
        nextCursor: page.nextCursor,
      };
    },
  };
}
