import { useQuery } from "@tanstack/react-query";
import { artifactQueryOptions } from "@/lib/artifacts/queries";
import { KindIcon } from "../kind-icon";

/*
 * A file of its own: a conversation's page draws the panel's title, and loads what this file imports
 * before it draws. Beside the viewer (artifact-viewer.tsx) it took the viewer and every kind's preview
 * into a conversation's first screen (app/tests/first-screen-requests.test.ts).
 */

/** The panel's own title for an artifact: its kind and its title, beside the panel's close button. */
export function ArtifactPanelTitle({ artifactId }: { artifactId: string }) {
  const artifact = useQuery(artifactQueryOptions(artifactId));
  if (!artifact.data) return <span className="px-2 text-sm">Artifact</span>;
  return (
    <span className="flex min-w-0 items-center gap-2 px-2">
      <KindIcon
        className="size-4 shrink-0 text-muted-foreground"
        kind={artifact.data.kind}
      />
      <span className="truncate font-medium text-sm">
        {artifact.data.title}
      </span>
    </span>
  );
}
