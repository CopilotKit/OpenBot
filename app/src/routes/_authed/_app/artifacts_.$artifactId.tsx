import { IconChevronLeft } from "@/components/icons";
import { createFileRoute, Link } from "@tanstack/react-router";
import { z } from "zod";
import { versionSearch } from "@/components/artifacts/artifact-panel";
import { ArtifactViewer } from "@/components/artifacts/viewer/artifact-viewer";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { Button } from "@/components/ui/button";

/**
 * One artifact, full screen in the app: the same viewer as the panel, with the room to read a deck
 * or a dashboard. `?version=<n>` opens an older version, as a chat card's Open does.
 */
export const Route = createFileRoute("/_authed/_app/artifacts_/$artifactId")({
  validateSearch: z.object({ version: versionSearch }),
  component: FullScreenArtifact,
});

function FullScreenArtifact() {
  const { artifactId } = Route.useParams();
  const { version } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-1 border-border border-b px-3">
        <SidebarToggle />
        <Button
          render={(props) => <Link {...props} to="/artifacts" />}
          size="sm"
          variant="ghost"
        >
          <IconChevronLeft data-icon="inline-start" />
          Artifacts
        </Button>
      </div>
      <div className="flex min-h-0 w-full flex-1 flex-col">
        <ArtifactViewer
          artifactId={artifactId}
          key={artifactId}
          onOpenArtifact={(copy) =>
            void navigate({
              params: { artifactId: copy },
              search: {},
              to: "/artifacts/$artifactId",
            })
          }
          // Deleted: back to the Artifacts page, in place of the page that showed it.
          onDeleted={() => navigate({ replace: true, to: "/artifacts" })}
          onVersionChange={(next) =>
            void navigate({ replace: true, search: { version: next } })
          }
          place="page"
          version={version}
        />
      </div>
    </div>
  );
}
