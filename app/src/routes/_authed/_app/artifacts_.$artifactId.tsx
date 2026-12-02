import {
  createFileRoute,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { z } from "zod";
import { ArtifactFullPage } from "@/components/artifacts/artifact-full-page";
import { versionSearch } from "@/components/artifacts/artifact-panel";

/**
 * One artifact, on its own address: the same full page the Artifacts page opens over its list, with
 * the room to read a deck or a dashboard. `?version=<n>` opens an older version, as a chat card's
 * Open does. Back is a link to the Artifacts page, or, opened with the panel's Open full screen,
 * "Back" to the conversation it came from.
 */
export const Route = createFileRoute("/_authed/_app/artifacts_/$artifactId")({
  validateSearch: z.object({ version: versionSearch }),
  component: FullScreenArtifact,
});

function FullScreenArtifact() {
  const { artifactId } = Route.useParams();
  const { version } = Route.useSearch();
  const navigate = Route.useNavigate();
  const router = useRouter();
  const fromConversation = useLocation({
    select: (location) => location.state.artifactFromConversation === true,
  });
  return (
    <ArtifactFullPage
      artifactId={artifactId}
      backLabel={fromConversation ? "Back" : undefined}
      onBack={fromConversation ? () => router.history.back() : undefined}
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
      version={version}
    />
  );
}
