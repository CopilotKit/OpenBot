import { createFileRoute } from "@tanstack/react-router";
import { ArtifactVersionsPage } from "@/components/artifacts/admin/artifact-policy-page";

/** How long earlier versions of artifacts are kept, on a page of its own, opened from Artifacts. */
export const Route = createFileRoute("/_authed/admin/artifacts_/versions")({
  component: ArtifactVersionsPage,
});
