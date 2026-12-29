import { queryOptions } from "@tanstack/react-query";
import {
  listBotFolders,
  listBotPlaces,
} from "@/lib/api/generated/bot-folders/bot-folders";
import type { BotFolder, BotPlace } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

/**
 * Bot admin's folders: the Org library, which an organization's admins curate and every member sees,
 * and each person's own My bots. api/openapi/bot-admin-folders.yaml is the contract.
 *
 * FOLDERS ONLY ORGANIZE. Where a Bot sits never changes who can see or use it; the server says so on
 * every operation, and nothing here reads a folder as a share.
 */

/** A folder as the server answers it, `canEdit` its verdict for the person. */
export type BotFolderRecord = BotFolder;

/** Where one Bot sits: the Org library (top or a folder), or one of the person's My bots folders. */
export type BotPlaceRecord = BotPlace;

/** Every folder the person can see, and whether they may add to the Org library (an admin). */
export type BotFolderList = {
  folders: BotFolderRecord[];
  /** The server's verdict: only an admin of the organization adds to the Org library. */
  canAddToLibrary: boolean;
};

export const botFolderKeys = {
  all: ["bot-folders"] as const,
  folders: () => ["bot-folders", "folders"] as const,
  places: () => ["bot-folders", "places"] as const,
};

/**
 * Every page of a list, read to the end. A server that hands back the cursor it was given would
 * never end the list, so a repeated cursor ends it too (`everyBot`, lib/agents/queries.ts).
 */
async function everyPage<Page extends { nextCursor: string | null }>(
  read: (cursor: string | undefined) => Promise<Page>,
): Promise<Page[]> {
  const pages: Page[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    pages.push(page);
    if (cursor) seen.add(cursor);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && !seen.has(cursor));
  return pages;
}

/** Every folder in the Org library and the person's own My bots, library first. */
export function botFoldersQueryOptions(enabled = true) {
  return queryOptions({
    queryKey: botFolderKeys.folders(),
    enabled,
    queryFn: async ({ signal }): Promise<BotFolderList> => {
      const pages = await everyPage((cursor) =>
        listBotFolders(
          organizationId(),
          { limit: 100, ...(cursor ? { cursor } : {}) },
          { signal, fallback: "Couldn't load your folders." },
        ),
      );
      return {
        folders: pages.flatMap((page) => page.folders),
        canAddToLibrary: pages[0]?.canAddToLibrary === true,
      };
    },
  });
}

/**
 * Where the person's Bots sit: every Bot in the Org library, and each of their own Bots that sits in
 * one of their folders. A Bot of theirs listed nowhere sits at the top of My bots; a Bot they can use
 * that is neither theirs nor in the library is shared with them.
 */
export function botPlacesQueryOptions(enabled = true) {
  return queryOptions({
    queryKey: botFolderKeys.places(),
    enabled,
    queryFn: async ({ signal }): Promise<BotPlaceRecord[]> => {
      const pages = await everyPage((cursor) =>
        listBotPlaces(
          organizationId(),
          { limit: 100, ...(cursor ? { cursor } : {}) },
          { signal, fallback: "Couldn't load where your Bots sit." },
        ),
      );
      return pages.flatMap((page) => page.places);
    },
  });
}
