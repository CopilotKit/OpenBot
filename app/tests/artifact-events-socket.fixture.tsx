import { createRoot } from "react-dom/client";
import { useArtifactEvents } from "@/lib/artifacts/events";
import { setCurrentOrganization } from "@/lib/organizations/current";

// As the app's sign-in leaves it: the person works in their organization.
setCurrentOrganization("default");

/**
 * An open artifact's socket, as the viewer holds it (`useArtifactEvents`), for
 * artifact-events-socket.test.ts: the page shows nothing but whether access ended.
 */
function Watching() {
  const ended = useArtifactEvents("6Qm2vX9kLp4Rt8Wz1Nc7Hb");
  return (
    <p data-ended={ended ?? ""}>{ended ? `ended: ${ended}` : "watching"}</p>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Watching />);
