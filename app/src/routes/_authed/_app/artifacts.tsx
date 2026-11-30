import { createFileRoute } from "@tanstack/react-router";
import { useCallback } from "react";
import { z } from "zod";
import {
  ARTIFACT_PANEL_WIDTH,
  ArtifactPanelViewer,
  artifactPanelSearch,
} from "@/components/artifacts/artifact-panel";
import {
  type ArtifactsFilter,
  ArtifactsPage,
} from "@/components/artifacts/artifacts-page";
import { ArtifactPanelTitle } from "@/components/artifacts/viewer/artifact-viewer";
import { DetailPanel } from "@/components/layout/detail-panel";
import { KINDS } from "@/lib/artifacts/words";
import { searchText } from "@/lib/search-text";

/**
 * The Artifacts page, under Conversations: everything Bots made that the person can open. Which list,
 * the kind, the search and grid or list are in the address, so the page comes back as it was left;
 * an artifact opened from it shows in the panel beside the list (`?artifact=<id>`).
 */
const artifactsSearchSchema = z.object({
  scope: z
    .enum(["all", "mine", "shared", "pinned"])
    .optional()
    .catch(undefined),
  kind: z
    .enum(KINDS as [string, ...string[]])
    .optional()
    .catch(undefined),
  q: z.preprocess((value) => searchText(value), z.string().optional()),
  view: z.enum(["grid", "list"]).optional().catch(undefined),
  ...artifactPanelSearch,
});

export const Route = createFileRoute("/_authed/_app/artifacts")({
  validateSearch: artifactsSearchSchema,
  component: ArtifactsRoute,
});

function ArtifactsRoute() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const filter: ArtifactsFilter = {
    scope: search.scope ?? "all",
    kind: search.kind as ArtifactsFilter["kind"],
    search: search.q ?? "",
    view: search.view ?? "grid",
  };
  const change = useCallback(
    (next: Partial<ArtifactsFilter>) =>
      void navigate({
        replace: true,
        search: (previous) => ({
          ...previous,
          ...("scope" in next
            ? { scope: next.scope === "all" ? undefined : next.scope }
            : {}),
          ...("kind" in next ? { kind: next.kind } : {}),
          ...("search" in next ? { q: next.search || undefined } : {}),
          ...("view" in next
            ? { view: next.view === "grid" ? undefined : next.view }
            : {}),
        }),
      }),
    [navigate],
  );
  const open = (artifactId: string | undefined) =>
    void navigate({
      search: (previous) => ({
        ...previous,
        artifact: artifactId,
        artifactVersion: undefined,
      }),
    });

  return (
    <DetailPanel
      detail={
        search.artifact ? (
          <ArtifactPanelViewer
            artifactId={search.artifact}
            onVersionChange={(version) =>
              void navigate({
                replace: true,
                search: (previous) => ({
                  ...previous,
                  artifactVersion: version,
                }),
              })
            }
            version={search.artifactVersion}
          />
        ) : null
      }
      detailWidth={ARTIFACT_PANEL_WIDTH}
      onClose={() => open(undefined)}
      open={search.artifact !== undefined}
      title={
        search.artifact ? (
          <ArtifactPanelTitle artifactId={search.artifact} />
        ) : undefined
      }
    >
      <div className="flex h-full min-h-0 flex-col">
        <ArtifactsPage
          filter={filter}
          onFilterChange={change}
          onOpen={open}
          openId={search.artifact}
        />
      </div>
    </DetailPanel>
  );
}
