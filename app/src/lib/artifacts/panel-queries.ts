import type { ArtifactSummary } from "@/lib/api/generated/model";
import { artifactListQueryOptions } from "./queries";

/**
 * THE NEW DESIGN'S ARTIFACTS PANEL READS, in one place.
 *
 * A Bot's Artifacts page lists the artifacts made in the person's conversations with that Bot
 * (`botId` on listArtifacts). A server older than `listFilters` doesn't read `botId` and would list
 * every artifact as the Bot's, so there the panel lists none under the Bot's name and offers All
 * artifacts only (`narrows`).
 */

/** Which artifacts the panel lists: one Bot's, or every one the person can open. */
export type PanelArtifactsScope = { botId: string | null };

/** The panel's list, a page at a time: one Bot's (its pins first), or the person's whole list. */
export function panelArtifactsQueryOptions(scope: PanelArtifactsScope) {
  return artifactListQueryOptions(
    scope.botId ? { view: "all", botId: scope.botId } : { view: "all" },
  );
}

/**
 * Who can open it, as a row says it: "Anyone with the link", "Everyone in Acme", "Shared with you",
 * or "Private" for the person's own that only those they chose can open. The list doesn't say how
 * many people those are, so it never guesses at "Only you".
 */
export function accessLabel(
  artifact: Pick<ArtifactSummary, "visibility" | "owner">,
  me: string | undefined,
  organizationName: string | undefined,
): string {
  if (artifact.visibility === "public") return "Anyone with the link";
  if (artifact.visibility === "organization")
    return organizationName
      ? `Everyone in ${organizationName}`
      : "Everyone in your organization";
  if (me !== undefined && artifact.owner.id !== me) return "Shared with you";
  return "Private";
}
