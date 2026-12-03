import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useRef } from "react";
import { z } from "zod";
import { ArtifactFullPage } from "@/components/artifacts/artifact-full-page";
import { artifactPanelSearch } from "@/components/artifacts/artifact-panel";
import {
  type ArtifactsFilter,
  ArtifactsPage,
} from "@/components/artifacts/artifacts-page";
import type { ArtifactKind } from "@/lib/artifacts/queries";
import { KINDS } from "@/lib/artifacts/words";
import { searchText } from "@/lib/search-text";
import { cn } from "@/lib/utils";

/**
 * The Artifacts page, under Conversations: everything Bots made that the person can open. Which list
 * (`show`), the kind, the search (`q`) and grid or list (`layout`) are in the address, so the page
 * comes back as it was left. An artifact opened from it (`?artifact=<id>`) shows full page, over the
 * list. The list stays drawn under it, hidden, so Back finds it scrolled where it was.
 */
const artifactsSearchSchema = z.object({
  show: z.enum(["all", "mine", "shared", "pinned"]).optional().catch(undefined),
  kind: z
    .enum(KINDS as [ArtifactKind, ...ArtifactKind[]])
    .optional()
    .catch(undefined),
  q: z.preprocess((value) => searchText(value), z.string().optional()),
  layout: z.enum(["grid", "list"]).optional().catch(undefined),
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
    view: search.show ?? "all",
    kind: search.kind,
    search: search.q ?? "",
    layout: search.layout ?? "grid",
  };
  const change = useCallback(
    (next: Partial<ArtifactsFilter>) =>
      void navigate({
        replace: true,
        search: (previous) => ({
          ...previous,
          ...("view" in next
            ? { show: next.view === "all" ? undefined : next.view }
            : {}),
          ...("kind" in next ? { kind: next.kind } : {}),
          ...("search" in next ? { q: next.search || undefined } : {}),
          ...("layout" in next
            ? { layout: next.layout === "grid" ? undefined : next.layout }
            : {}),
        }),
      }),
    [navigate],
  );
  const router = useRouter();
  // Opened from a tile here, the list is the entry before this one: Back goes back to it. Opened from
  // a link or a reload, there is no such entry, and Back goes to the list in its place.
  const openedHere = useRef(false);
  const open = (artifactId: string) => {
    openedHere.current = true;
    void navigate({
      search: (previous) => ({
        ...previous,
        artifact: artifactId,
        artifactVersion: undefined,
      }),
    });
  };
  const back = () => {
    if (openedHere.current) {
      openedHere.current = false;
      router.history.back();
      return;
    }
    void navigate({
      replace: true,
      search: (previous) => ({
        ...previous,
        artifact: undefined,
        artifactVersion: undefined,
      }),
    });
  };

  // Closed, focus goes back to the tile or row that opened it, under the viewer until now.
  const opened = search.artifact;
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (opened) {
      last.current = opened;
      return;
    }
    openedHere.current = false;
    const id = last.current;
    last.current = undefined;
    if (!id) return;
    const target = document.querySelector(
      `[data-artifact-id="${CSS.escape(id)}"]`,
    );
    const control = target?.matches("button")
      ? target
      : target?.querySelector("button");
    (control as HTMLElement | null | undefined)?.focus({ preventScroll: true });
  }, [opened]);

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {/* Hidden, not taken away, while an artifact is open over it: it keeps its scroll. */}
      <div
        className={cn("flex h-full min-h-0 flex-col", opened && "invisible")}
        inert={opened ? true : undefined}
      >
        <ArtifactsPage
          filter={filter}
          onFilterChange={change}
          onOpen={open}
          openId={opened}
        />
      </div>
      {opened ? (
        <div
          className="absolute inset-0 flex flex-col bg-background"
          data-slot="artifact-full-page"
        >
          <ArtifactFullPage
            artifactId={opened}
            focusBack={openedHere.current}
            key={opened}
            onBack={back}
            // Deleted: back to the list, without it.
            onDeleted={() =>
              navigate({
                replace: true,
                search: (previous) => ({
                  ...previous,
                  artifact: undefined,
                  artifactVersion: undefined,
                }),
              })
            }
            // A duplicate takes the original's place, so Back still leads to the list.
            onOpenArtifact={(copy) =>
              void navigate({
                replace: true,
                search: (previous) => ({
                  ...previous,
                  artifact: copy,
                  artifactVersion: undefined,
                }),
              })
            }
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
        </div>
      ) : null}
    </div>
  );
}
