import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  getArtifact,
  getArtifactContent,
  getArtifactVersion,
  listArtifacts,
  listArtifactVersions,
} from "@/lib/api/generated/artifacts/artifacts";
import type {
  Artifact,
  ArtifactKind,
  ArtifactListView,
  ArtifactPage,
  ArtifactSummary,
  ArtifactThumbnail,
  ArtifactVersion,
  ArtifactVersionContent,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";

export type {
  Artifact,
  ArtifactAuthor,
  ArtifactKind,
  ArtifactListView,
  ArtifactSummary,
  ArtifactThumbnail,
  ArtifactVersion,
  ArtifactVersionContent,
  ArtifactVisibility,
} from "@/lib/api/generated/model";

/** Which artifacts a list asks for: the view, the kind, and what was typed in the search box. */
export type ArtifactListFilter = {
  view: ArtifactListView;
  kind?: ArtifactKind;
  search?: string;
  /**
   * Only those made in the caller's conversations with this Bot. Sent only where getDeployment says
   * `listFilters`: an older server ignores it and lists every artifact.
   */
  botId?: string;
};

export const artifactKeys = {
  all: ["artifacts"] as const,
  lists: () => ["artifacts", "list"] as const,
  list: (filter: ArtifactListFilter) =>
    ["artifacts", "list", { ...filter }] as const,
  /** The artifact a drawing became, under the lists, so whatever reads every list again reads it too. */
  fromDrawing: (conversationId: string, surfaceId: string) =>
    ["artifacts", "list", "drawing", conversationId, surfaceId] as const,
  detail: (artifactId: string) => ["artifacts", "detail", artifactId] as const,
  /** The current version's content, which moves on with every save. */
  current: (artifactId: string) =>
    ["artifacts", "current", artifactId] as const,
  versions: (artifactId: string) =>
    ["artifacts", "versions", artifactId] as const,
  /** A version is written once and never changes, so its content is kept for good. */
  version: (artifactId: string, version: number) =>
    ["artifacts", "version", artifactId, version] as const,
  /** A page version's still picture, asked for again while the server is still making it. */
  thumbnail: (artifactId: string, version: number) =>
    ["artifacts", "thumbnail", artifactId, version] as const,
  /** A page version's address on the artifacts host, which is good for minutes, not for good. */
  frame: (artifactId: string, version: number) =>
    ["artifacts", "frame", artifactId, version] as const,
};

const PAGE = 48;

/**
 * The artifacts the person can open, a page at a time, most recently changed first: every one, their
 * own, those shared with them, or those they pinned, narrowed by kind and by part of a title. The
 * server searches and filters (listArtifacts).
 */
export function artifactListQueryOptions(filter: ArtifactListFilter) {
  return infiniteQueryOptions({
    queryKey: artifactKeys.list(filter),
    queryFn: ({ pageParam, signal }): Promise<ArtifactPage> =>
      listArtifacts(
        organizationId(),
        {
          view: filter.view,
          ...(filter.kind ? { kind: [filter.kind] } : {}),
          ...(filter.search ? { search: filter.search } : {}),
          ...(filter.botId ? { botId: filter.botId } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
          limit: PAGE,
        },
        { signal, fallback: "Couldn't load your artifacts." },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });
}

/**
 * THE ARTIFACT A DRAWING BECAME, for the canvas's Open artifact: the newest one the person can open
 * made from surface `surfaceId` in conversation `conversationId` (listArtifacts `conversationId` and
 * `surfaceId`), or null while none was. Asked only where getDeployment says `artifactsFromDrawings`.
 *
 * Read as a tolerant reader: only an artifact whose own source names this very drawing counts, so a
 * server that lists more than it was asked for never turns Make into Open for the wrong artifact.
 */
export function artifactFromDrawingQueryOptions(
  conversationId: string,
  surfaceId: string,
) {
  return queryOptions({
    queryKey: artifactKeys.fromDrawing(conversationId, surfaceId),
    queryFn: async ({ signal }): Promise<ArtifactSummary | null> => {
      const page = await listArtifacts(
        organizationId(),
        { conversationId, surfaceId, limit: 1 },
        { signal, fallback: "Couldn't load this drawing's artifact." },
      );
      return (
        page.artifacts.find(
          (artifact) =>
            artifact.source?.conversationId === conversationId &&
            artifact.source.surfaceId === surfaceId,
        ) ?? null
      );
    },
  });
}

/** One artifact's record, with its current version's number and the server's verdicts. */
export function artifactQueryOptions(artifactId: string) {
  return queryOptions({
    queryKey: artifactKeys.detail(artifactId),
    queryFn: async ({ signal }): Promise<Artifact> =>
      (
        await getArtifact(organizationId(), artifactId, {
          signal,
          fallback: "Couldn't load this artifact.",
        })
      ).artifact,
  });
}

/** Every version, newest first, read to the last page. */
export function artifactVersionsQueryOptions(artifactId: string) {
  return queryOptions({
    queryKey: artifactKeys.versions(artifactId),
    queryFn: async ({ signal }): Promise<ArtifactVersion[]> => {
      const all: ArtifactVersion[] = [];
      let cursor: string | undefined;
      do {
        const page = await listArtifactVersions(
          organizationId(),
          artifactId,
          { limit: 100, ...(cursor ? { cursor } : {}) },
          { signal, fallback: "Couldn't load this artifact's versions." },
        );
        all.push(...page.versions);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return all.sort((a, b) => b.number - a.number);
    },
  });
}

/** One version and what it held. Never read again once read: a version can't change. */
export function artifactVersionQueryOptions(
  artifactId: string,
  version: number,
) {
  return queryOptions({
    queryKey: artifactKeys.version(artifactId, version),
    queryFn: ({ signal }): Promise<ArtifactVersionContent> =>
      getArtifactVersion(organizationId(), artifactId, version, {
        signal,
        fallback: `Couldn't load version ${version}.`,
      }),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** How often a page's picture is asked for again while the server makes it, and how many times. */
const THUMBNAIL_POLL_MS = 3_000;
const THUMBNAIL_POLLS = 40;

/**
 * A page version's still picture (`thumbnail` of the version read), for a glimpse whose first read
 * came before the picture was made. Read again every few seconds while there is none, a bounded
 * number of times, apart from the version's own entry, so a viewer showing that version keeps its
 * frame's address and doesn't load the page again. Null while there is none.
 */
export function artifactThumbnailQueryOptions(
  artifactId: string,
  version: number,
) {
  return queryOptions({
    queryKey: artifactKeys.thumbnail(artifactId, version),
    queryFn: async ({ signal }): Promise<ArtifactThumbnail | null> =>
      (
        await getArtifactVersion(organizationId(), artifactId, version, {
          signal,
          fallback: `Couldn't load version ${version}.`,
        })
      ).thumbnail ?? null,
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: (query) =>
      query.state.data === null && query.state.dataUpdateCount < THUMBNAIL_POLLS
        ? THUMBNAIL_POLL_MS
        : false,
  });
}

/**
 * How long a page's address is used after it was read. The address the app frames a page at carries
 * a content ticket naming the person, which the server makes good for five minutes
 * (server artifacts/host/ticket.ts `CONTENT_TICKET_SECONDS`); past that the artifacts host no longer
 * knows who is asking, and a private page answers "Not found". So an address is framed only while
 * well inside that, and read again otherwise.
 */
export const FRAME_ADDRESS_FRESH_MS = 2 * 60_000;

/**
 * A page version's address on the artifacts host (`contentUrl`), read fresh for a frame about to load
 * it: a version never changes, but the address it is framed at carries a ticket that runs out, so it
 * is never kept past {@link FRAME_ADDRESS_FRESH_MS}. Null where there is no artifacts host.
 */
export function artifactFrameAddressQueryOptions(
  artifactId: string,
  version: number,
) {
  return queryOptions({
    queryKey: artifactKeys.frame(artifactId, version),
    queryFn: async ({ signal }): Promise<string | null> =>
      (
        await getArtifactVersion(organizationId(), artifactId, version, {
          signal,
          fallback: `Couldn't load version ${version}.`,
        })
      ).contentUrl ?? null,
    staleTime: FRAME_ADDRESS_FRESH_MS,
    gcTime: FRAME_ADDRESS_FRESH_MS,
    // A frame keeps the address it loaded (`useFrameAddress`): reading again on focus would only
    // make an address nothing uses.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/** The current version and what it holds, for a glimpse of an artifact in a list. */
export function artifactCurrentContentQueryOptions(artifactId: string) {
  return queryOptions({
    queryKey: artifactKeys.current(artifactId),
    queryFn: ({ signal }): Promise<ArtifactVersionContent> =>
      getArtifactContent(organizationId(), artifactId, {
        signal,
        fallback: "Couldn't load this artifact.",
      }),
  });
}
