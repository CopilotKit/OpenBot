import { queryOptions } from "@tanstack/react-query";
import {
  reviewOrganizationToolPermissions,
  reviewToolPermissions,
} from "@/lib/api/generated/approval-rules/approval-rules";
import type {
  OrganizationToolPermissionsProposal,
  ToolPermissionsProposal,
  ToolPermissionsResult,
  ToolPermissionsReview,
  ToolPermissionsReviewRow,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";

/**
 * Many of one connector's action permissions changed together: a review of what a proposal would do
 * (every action, before and after, with counts), then one save of exactly what was reviewed
 * (`mutations.ts`). The admin's connector page and its Read only screen draw the review; milestone 2's
 * Edit multiple actions screen draws the same one for a person's own Bots.
 *
 * The review writes nothing. Its `reviewToken` stands for the review as it was worked out, and the
 * save sends it back: the server refuses with REVIEW_OUTDATED when anything changed since, and the
 * screen reviews again.
 */

export type ToolPermissionReview = ToolPermissionsReview;
export type ToolPermissionReviewRow = ToolPermissionsReviewRow;
export type ToolPermissionSave = ToolPermissionsResult;
export type OrganizationProposal = OrganizationToolPermissionsProposal;
export type PersonalProposal = ToolPermissionsProposal;

/** Who a review is for: everybody's Bots (an admin), or the person's own. */
export type ToolPermissionScope = "organization" | "mine";

/** The server couldn't read the connector's whole catalog: never an empty list, always a retry. */
export const CATALOG_UNAVAILABLE = "CATALOG_UNAVAILABLE";
/** Something the review showed changed before the save: nothing was saved, review again. */
export const REVIEW_OUTDATED = "REVIEW_OUTDATED";

export const isCatalogUnavailable = (error: unknown): boolean =>
  error instanceof ClientError && error.code === CATALOG_UNAVAILABLE;

export const isReviewOutdated = (error: unknown): boolean =>
  error instanceof ClientError && error.code === REVIEW_OUTDATED;

export const toolPermissionReviewKeys = {
  all: ["tool-permission-reviews"] as const,
  organization: (appId: string, proposal: OrganizationProposal) =>
    ["tool-permission-reviews", "organization", appId, { proposal }] as const,
  mine: (appId: string, proposal: PersonalProposal) =>
    ["tool-permission-reviews", "mine", appId, { proposal }] as const,
};

/**
 * What saving `proposal` for everybody's Bots would do to one connector's actions. A POST that writes
 * nothing, keyed by the proposal, so turning read-only on and off are two reviews. Never kept once the
 * screen leaves (`gcTime: 0`) and never answered from the cache when it comes back (`staleTime: 0`):
 * a review is about this moment, and the save refuses an old one anyway.
 */
export function organizationToolPermissionsReviewQueryOptions(
  appId: string,
  proposal: OrganizationProposal,
) {
  return queryOptions({
    queryKey: toolPermissionReviewKeys.organization(appId, proposal),
    queryFn: ({ signal }): Promise<ToolPermissionReview> =>
      reviewOrganizationToolPermissions(
        organizationId(),
        appId,
        proposal,
        { "Idempotency-Key": idempotencyKey() },
        { signal, fallback: "Couldn't work out what this would change." },
      ),
    staleTime: 0,
    gcTime: 0,
    // A refusal is the answer (admin only, a proposal that doesn't check); a missing catalog says retry.
    retry: false,
  });
}

/** The same for the person's own Bots: an action an admin holds comes back locked, with why. */
export function personalToolPermissionsReviewQueryOptions(
  appId: string,
  proposal: PersonalProposal,
) {
  return queryOptions({
    queryKey: toolPermissionReviewKeys.mine(appId, proposal),
    queryFn: ({ signal }): Promise<ToolPermissionReview> =>
      reviewToolPermissions(
        organizationId(),
        "me",
        appId,
        proposal,
        { "Idempotency-Key": idempotencyKey() },
        { signal, fallback: "Couldn't work out what this would change." },
      ),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/** The groups a row's transition is shown under, strictest first. */
export type ReviewTransition = "tightens" | "loosens" | "unchanged";

/** An unknown transition reads as loosens, so the person is shown it (the contract says so). */
export const transitionOf = (row: ToolPermissionReviewRow): ReviewTransition =>
  row.transition === "tightens" || row.transition === "unchanged"
    ? row.transition
    : "loosens";

/** The rows whose effective level changes, grouped by which way: what "Review N changes" opens. */
export function changedRows(review: ToolPermissionReview): {
  tightens: ToolPermissionReviewRow[];
  loosens: ToolPermissionReviewRow[];
} {
  const tightens: ToolPermissionReviewRow[] = [];
  const loosens: ToolPermissionReviewRow[] = [];
  for (const row of review.rows) {
    const transition = transitionOf(row);
    if (transition === "tightens") tightens.push(row);
    else if (transition === "loosens") loosens.push(row);
  }
  return { tightens, loosens };
}
