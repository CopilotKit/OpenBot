import { createFileRoute, redirect } from "@tanstack/react-router";
import {
  ArtifactTurnOffPage,
  guardedOf,
} from "@/components/artifacts/admin/artifact-policy-page";

/**
 * Turning off public links or outside invitations, confirmed on a page of its own: what it does to
 * the people who have access now, then Keep and Turn off. Any other word goes back to Artifacts.
 */
export const Route = createFileRoute(
  "/_authed/admin/artifacts_/turn-off/$setting",
)({
  beforeLoad: ({ params }) => {
    if (!guardedOf(params.setting))
      throw redirect({ to: "/admin/artifacts", replace: true });
  },
  component: AdminArtifactTurnOffPage,
});

function AdminArtifactTurnOffPage() {
  const { setting } = Route.useParams();
  const guarded = guardedOf(setting);
  // `beforeLoad` has sent anything else away.
  if (!guarded) return null;
  return <ArtifactTurnOffPage setting={guarded} />;
}
