import { useQuery } from "@tanstack/react-query";
import type { ArtifactSummary } from "@/lib/api/generated/model";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { artifactFromDrawingQueryOptions } from "./queries";

/**
 * THE ARTIFACT A DRAWING BECAME, for every place that offers "Make this an artifact" on a drawing:
 * the canvas's after-list and the row under a drawn answer in the conversation. One read per drawing
 * (`artifactFromDrawingQueryOptions`, one key), so the canvas and the row showing the same drawing
 * share it, and both turn Make into Open artifact together.
 *
 * Asked only where the server keeps drawings (`artifactsFromDrawings`) and the drawing has an id:
 * otherwise null, and Make is offered as before.
 */
export function useArtifactFromDrawing(
  conversationId: string | undefined,
  surfaceId: string | undefined,
): ArtifactSummary | null {
  const keepsDrawings =
    useQuery(deploymentCapabilitiesQueryOptions()).data
      ?.artifactsFromDrawings === true;
  return (
    useQuery({
      ...artifactFromDrawingQueryOptions(conversationId ?? "", surfaceId ?? ""),
      enabled: keepsDrawings && Boolean(conversationId) && Boolean(surfaceId),
    }).data ?? null
  );
}
