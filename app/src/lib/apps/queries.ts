import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { everyPage } from "@/lib/api/every-page";
import {
  getAppSetup,
  listAppDirectory,
  listApps,
  listAppTools,
} from "@/lib/api/generated/apps/apps";
import type {
  App,
  AppSetup,
  AppTool,
  CatalogueAppEntry,
  DirectoryAppEntry,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

/**
 * The apps this OpenBot has added, the directory it adds them from, and how apps are set up here,
 * read through the API's generated client.
 *
 * Every key sits under `["plugins"]`, so `invalidatePlugins` (lib/plugins/mutations.ts) refreshes
 * these reads with everything else an app change touches.
 */
export const appKeys = {
  all: ["plugins", "apps"] as const,
  setup: () => ["plugins", "apps", "setup"] as const,
  list: () => ["plugins", "apps", "list"] as const,
  catalogue: () => ["plugins", "apps", "catalogue"] as const,
  directory: (search: string) =>
    ["plugins", "apps", "directory", { search }] as const,
  /** The same directory a page at a time: its own key, since what it caches is pages, not a list. */
  directoryPages: (search: string) =>
    ["plugins", "apps", "directory-pages", { search }] as const,
  /** One app's actions a page at a time, for one search. */
  tools: (appId: string, search: string) =>
    ["plugins", "apps", "tools", appId, { search }] as const,
  /** Every one of an app's actions at once, read page after page: its own key, a list, not pages. */
  everyTool: (appId: string) =>
    ["plugins", "apps", "every-tool", appId] as const,
};

/** One page of an app's actions, where the next starts, and how many match across every page. */
export type AppToolsPage = {
  tools: AppTool[];
  nextCursor: string | null;
  total: number;
};

/** How many of an app's actions its page shows at a time. */
export const TOOLS_PAGE = 50;

/**
 * One app's actions, a page at a time, by name, with the Bots that may use each: listAppTools, read
 * from the database a page at a time. With a search, only the actions whose name or description holds
 * it: the server's search, so an action past the first page is found.
 */
export function appToolsQueryOptions(appId: string, search = "") {
  return infiniteQueryOptions({
    queryKey: appKeys.tools(appId, search),
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }): Promise<AppToolsPage> => {
      const page = await listAppTools(
        organizationId(),
        appId,
        {
          limit: TOOLS_PAGE,
          ...(search ? { search } : {}),
          ...(pageParam ? { cursor: pageParam as string } : {}),
        },
        { signal, fallback: "Couldn't load this connector's tools." },
      );
      return {
        tools: page.tools,
        nextCursor: page.nextCursor,
        total: page.total,
      };
    },
    getNextPageParam: (page: AppToolsPage) => page.nextCursor ?? undefined,
  });
}

/** The most a page holds, so a whole list takes as few requests as it can. */
const PAGE = 100;

/**
 * Every one of an app's actions, read from listAppTools page after page until the last: for a screen
 * that works something out from all of them at once (the kinds of action on a connector's page, and
 * how many of each), so an action past any page counts. A page that fails fails the read: a part of
 * the catalog is never shown as all of it.
 */
export function everyAppToolQueryOptions(appId: string) {
  return queryOptions({
    queryKey: appKeys.everyTool(appId),
    queryFn: ({ signal }): Promise<AppTool[]> =>
      everyPage(async (cursor) => {
        const page = await listAppTools(
          organizationId(),
          appId,
          { limit: PAGE, ...(cursor ? { cursor } : {}) },
          { signal, fallback: "Couldn't load this connector's actions." },
        );
        return { items: page.tools, nextCursor: page.nextCursor };
      }),
  });
}

/**
 * How apps are set up on this OpenBot: whether the directory is available and which service it
 * comes from (the screens pick their own directory page by it), the address an admin registers with
 * an app's vendor, and whether a Bot can use an app's actions without a key of its own.
 */
export function appSetupQueryOptions() {
  return queryOptions({
    queryKey: appKeys.setup(),
    queryFn: ({ signal }): Promise<AppSetup> =>
      getAppSetup(organizationId(), {
        signal,
        fallback: "Couldn't load how connectors are set up",
      }),
    // A deployment setting: it changes only when an admin changes the server's configuration.
    staleTime: 5 * 60_000,
  });
}

/**
 * Every app added here, with the actions each offers and the Bots that may use each one: every page
 * of listApps, by title. The screens look apps up by id in it, so it is read whole.
 */
export function appsQueryOptions() {
  return queryOptions({
    queryKey: appKeys.list(),
    queryFn: ({ signal }): Promise<App[]> =>
      everyPage(async (cursor) => {
        const page = await listApps(
          organizationId(),
          { limit: PAGE, ...(cursor ? { cursor } : {}) },
          {
            signal,
            fallback: "Couldn't load your connectors. Try again in a moment.",
          },
        );
        return { items: page.apps, nextCursor: page.nextCursor };
      }),
  });
}

/** One entry of OpenBot's own catalogue, as the screens draw it. */
export type CatalogueItem = Omit<
  CatalogueAppEntry,
  "id" | "source" | "appId"
> & {
  /** The entry's key, which is also the id of the app it is added as. */
  key: string;
};

/** The catalogue's entry ids are `catalogue:<key>`; the key is what the screens and app ids use. */
export function catalogueKey(entryId: string): string {
  return entryId.replace(/^catalogue:/, "");
}

/**
 * OpenBot's own catalogue: every entry this edition offers, and any already added whatever the
 * edition, in the catalogue's order. Anybody signed in may read it.
 */
export function catalogueQueryOptions() {
  return queryOptions({
    queryKey: appKeys.catalogue(),
    queryFn: async ({ signal }): Promise<CatalogueItem[]> => {
      const entries = await everyPage(async (cursor) => {
        const page = await listAppDirectory(
          organizationId(),
          { source: "catalogue", limit: PAGE, ...(cursor ? { cursor } : {}) },
          {
            signal,
            fallback: "Couldn't load your connectors. Try again in a moment.",
          },
        );
        return { items: page.entries, nextCursor: page.nextCursor };
      });
      return entries
        .filter(
          (entry): entry is CatalogueAppEntry => entry.source === "catalogue",
        )
        .map(({ id, source: _source, appId: _appId, ...entry }) => ({
          ...entry,
          key: catalogueKey(id),
        }));
    },
  });
}

/** One app of the wider directory, as the picker shows it. */
export type DirectoryApp = DirectoryAppEntry;

/**
 * The wider directory an admin adds apps from, searched by name or description: every page of
 * listAppDirectory with source=directory. `appId` names the app an entry was added as.
 */
export function directoryAppsQueryOptions(search: string) {
  return queryOptions({
    queryKey: appKeys.directory(search),
    queryFn: async ({ signal }): Promise<DirectoryApp[]> => {
      const entries = await everyPage(async (cursor) => {
        const page = await listAppDirectory(
          organizationId(),
          {
            source: "directory",
            limit: PAGE,
            ...(search ? { search } : {}),
            ...(cursor ? { cursor } : {}),
          },
          {
            signal,
            fallback:
              "Couldn't load the connectors you can connect. Try again in a moment.",
          },
        );
        return { items: page.entries, nextCursor: page.nextCursor };
      });
      return entries.filter(
        (entry): entry is DirectoryAppEntry => entry.source === "directory",
      );
    },
  });
}

/** One page of the wider directory, as Browse apps reads it. */
export type DirectoryAppPage = {
  apps: DirectoryApp[];
  nextCursor: string | null;
  /** How many apps the whole list holds for this search, or null where the server doesn't say. */
  total: number | null;
};

/** How many apps a page of Browse apps holds: enough to fill the screen, few enough to come at once. */
const DIRECTORY_PAGE = 50;

async function directoryPage(
  search: string,
  cursor: string,
  signal: AbortSignal,
): Promise<DirectoryAppPage> {
  const page = await listAppDirectory(
    organizationId(),
    {
      source: "directory",
      limit: DIRECTORY_PAGE,
      /*
       * And the apps this OpenBot can't connect, last, each saying why (`cannotConnect`), so a person
       * who looks for one finds it marked not available here, as ChatGPT and Claude mark theirs,
       * instead of finding nothing or a Connect that can't work.
       */
      unavailable: true,
      ...(search ? { search } : {}),
      ...(cursor ? { cursor } : {}),
    },
    {
      signal,
      fallback:
        "Couldn't load the connectors you can connect. Try again in a moment.",
    },
  );
  return {
    apps: page.entries.filter(
      (entry): entry is DirectoryAppEntry => entry.source === "directory",
    ),
    nextCursor: page.nextCursor,
    total: page.total ?? null,
  };
}

/** Popular picks need only the first page of an exact-name lookup. */
export function popularAppQueryOptions(name: string) {
  return queryOptions({
    queryKey: [...appKeys.all, "popular", name],
    queryFn: ({ signal }) => directoryPage(name, "", signal),
    staleTime: 5 * 60_000,
  });
}

/**
 * The wider directory, searched by name or description, a page at a time: the first page as soon
 * as it comes, and each next one when the screen asks for it.
 *
 * The directory holds about two thousand apps, and Browse apps once read every page of them before
 * it showed one: eighteen requests in a row, and a quarter of a minute on its placeholders. The
 * server answers the pages in the order the screen draws them (apps you sign in to first, then
 * apps that take a key, each by title), so each page is drawn as it arrives and nothing moves.
 */
export function directoryAppPagesQueryOptions(search: string) {
  return infiniteQueryOptions({
    queryKey: appKeys.directoryPages(search),
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) =>
      directoryPage(search, pageParam, signal),
    getNextPageParam: (page: DirectoryAppPage) => page.nextCursor ?? undefined,
  });
}

/** The directory's entry ids are `directory:<slug>`; the slug is what an app's own page is about. */
export function directorySlug(entryId: string | null): string | null {
  return entryId?.startsWith("directory:")
    ? entryId.slice("directory:".length)
    : null;
}
