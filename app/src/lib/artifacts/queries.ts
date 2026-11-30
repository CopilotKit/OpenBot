import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { organizationId } from "@/lib/api/request";
import {
  type ArtifactPage,
  getArtifact,
  getArtifactVersion,
  listArtifacts,
  listArtifactVersions,
} from "./api";
import type {
  Artifact,
  ArtifactListFilter,
  ArtifactVersion,
  ArtifactVersionContent,
} from "./types";

export type {
  Artifact,
  ArtifactAuthor,
  ArtifactKind,
  ArtifactListFilter,
  ArtifactScope,
  ArtifactVersion,
  ArtifactVersionContent,
  ArtifactVisibility,
  PageSource,
} from "./types";

export const artifactKeys = {
  all: ["artifacts"] as const,
  lists: () => ["artifacts", "list"] as const,
  list: (filter: ArtifactListFilter) =>
    ["artifacts", "list", { ...filter }] as const,
  detail: (artifactId: string) => ["artifacts", "detail", artifactId] as const,
  versions: (artifactId: string) =>
    ["artifacts", "versions", artifactId] as const,
  /** A version never changes once written, so its content is kept for good. */
  version: (artifactId: string, version: number) =>
    ["artifacts", "version", artifactId, version] as const,
};

const PAGE = 48;

/**
 * Artifacts the person can open, a page at a time: everything, their own, those shared with them,
 * or those they pinned, narrowed by kind and by what they typed. The server searches and filters.
 */
export function artifactListQueryOptions(filter: ArtifactListFilter) {
  return infiniteQueryOptions({
    queryKey: artifactKeys.list(filter),
    queryFn: ({ pageParam, signal }): Promise<ArtifactPage> =>
      listArtifacts(
        organizationId(),
        {
          scope: filter.scope,
          kind: filter.kind,
          search: filter.search,
          cursor: pageParam ?? undefined,
          limit: PAGE,
        },
        { signal, fallback: "Couldn't load your artifacts." },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });
}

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

/** Every version, newest first, read until the last page. */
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
          { cursor, limit: 100 },
          { signal, fallback: "Couldn't load this artifact's versions." },
        );
        all.push(...page.versions);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return all.sort((a, b) => b.version - a.version);
    },
  });
}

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
    // A version is written once and never changes.
    staleTime: Number.POSITIVE_INFINITY,
  });
}
