import { createFileRoute } from "@tanstack/react-router";
import { ArtifactPolicyPageInEveryEdition } from "@/components/artifacts/admin/artifact-policy-page";

export const Route = createFileRoute("/_authed/admin/artifacts")({
  component: ArtifactPolicyPageInEveryEdition,
});
