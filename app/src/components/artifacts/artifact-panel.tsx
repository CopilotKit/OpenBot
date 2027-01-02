import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { z } from "zod";
import { searchText } from "@/lib/search-text";

/*
 * The viewer loads when an artifact opens, not with the page: a conversation's page imports this file,
 * and with the viewer in it, every kind's preview came with its first screen
 * (app/tests/first-screen-requests.test.ts).
 */
const ArtifactViewer = lazy(() =>
  import("./viewer/artifact-viewer").then((module) => ({
    default: module.ArtifactViewer,
  })),
);

/**
 * An artifact's id in the address, read as the text it was: the router JSON-parses search values,
 * and a random id can happen to read as a number (`lib/search-text.ts`).
 */
export const artifactIdSearch = z.preprocess(
  (value) => searchText(value),
  z.string().min(1).optional(),
);

/** A version number in the address; anything else is no version (the newest). */
export const versionSearch = z.preprocess((value) => {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isInteger(number) && number > 0
    ? number
    : undefined;
}, z.number().int().positive().optional());

/**
 * The address parameters that open an artifact in a page's detail panel: `?artifact=<id>`, and
 * `&artifactVersion=<n>` when a chat card opened the version its turn made. Spread into a route's
 * search schema, so the panel survives a reload, can be linked to, and Back closes it.
 */
export const artifactPanelSearch = {
  artifact: artifactIdSearch,
  artifactVersion: versionSearch,
};

/**
 * Wider than the panel's usual 400px: an artifact is read there, beside the conversation, not
 * glanced at. A narrow window still gets it as a sheet over the page.
 */
export const ARTIFACT_PANEL_WIDTH = 560;

/** The viewer as the detail panel holds it: filling the panel, with full screen one step away. */
export function ArtifactPanelViewer({
  artifactId,
  version,
  onVersionChange,
}: {
  artifactId: string;
  version: number | undefined;
  onVersionChange: (version: number | undefined) => void;
}) {
  const navigate = useNavigate();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <Suspense fallback={null}>
        <ArtifactViewer
          artifactId={artifactId}
          fullScreen
          key={artifactId}
          onOpenArtifact={(copy) =>
            void navigate({
              to: ".",
              search: (previous: Record<string, unknown>) => ({
                ...previous,
                artifact: copy,
                artifactVersion: undefined,
              }),
            } as never)
          }
          // Deleted: the panel closes, and the page beside it stays.
          onDeleted={() =>
            navigate({
              to: ".",
              search: (previous: Record<string, unknown>) => ({
                ...previous,
                artifact: undefined,
                artifactVersion: undefined,
              }),
            } as never)
          }
          onVersionChange={onVersionChange}
          place="panel"
          version={version}
        />
      </Suspense>
    </div>
  );
}
