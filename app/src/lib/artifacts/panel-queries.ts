import type { ArtifactSummary } from "@/lib/api/generated/model";
import { type ArtifactListFilter, artifactListQueryOptions } from "./queries";

/**
 * THE NEW DESIGN'S ARTIFACTS PANEL READS, in one place, so the panel switches to the server's per-Bot
 * list the day it is served.
 *
 * A Bot's rail opens the Artifacts panel on that Bot's artifacts first. listArtifacts has no Bot
 * filter yet, so until it does (`ARTIFACTS_BY_BOT`), the panel lists every artifact the person can
 * open, as Home does, and names no Bot over them: a heading that says "{Bot}" over artifacts that
 * aren't only that Bot's would say something untrue.
 */
export const ARTIFACTS_BY_BOT = false;

/** Which artifacts the panel lists: those of the rail's Bot, or every one (Home). */
export type PanelArtifactsScope = { bot: string | null };

/** Whether the list the panel draws for `scope` is one Bot's, so it is headed by the Bot's name. */
export function scopedToBot(scope: PanelArtifactsScope): boolean {
  return ARTIFACTS_BY_BOT && scope.bot !== null;
}

/**
 * The panel's list, newest change first, a page at a time: the person's whole list, which the panel
 * splits into Pinned and the rest. One Bot's, once the server can say which are.
 */
export function panelArtifactsQueryOptions(scope: PanelArtifactsScope) {
  const filter: ArtifactListFilter & { bot?: string } = { view: "all" };
  if (scopedToBot(scope) && scope.bot) filter.bot = scope.bot;
  return artifactListQueryOptions(filter);
}

/**
 * How many people and teams an artifact is shared with, where the list says. Today's list doesn't, so
 * this is undefined, and a private artifact of the person's own says "Private" rather than guess at
 * "Only you".
 */
export function sharedCount(artifact: ArtifactSummary): number | undefined {
  const count = (artifact as ArtifactSummary & { sharedWith?: unknown })
    .sharedWith;
  return typeof count === "number" ? count : undefined;
}

/**
 * Who can open it, as a row in the panel says it: "Anyone with the link", "Everyone in Acme", "Only
 * you", "Shared with 2", "Shared with you".
 */
export function accessLabel(
  artifact: ArtifactSummary,
  me: string | undefined,
  organizationName: string | undefined,
): string {
  if (artifact.visibility === "public") return "Anyone with the link";
  if (artifact.visibility === "organization")
    return organizationName
      ? `Everyone in ${organizationName}`
      : "Everyone in the organization";
  if (me !== undefined && artifact.owner.id !== me) return "Shared with you";
  const count = sharedCount(artifact);
  if (count === undefined) return "Private";
  return count > 0 ? `Shared with ${count}` : "Only you";
}
