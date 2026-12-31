import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  applyOrganizationToolPermissions,
  applyToolPermissions,
} from "@/lib/api/generated/approval-rules/approval-rules";
import type { App } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { teamToolPermissionKeys, toolPermissionKeys } from "@/lib/approvals";
import { appKeys } from "@/lib/apps/queries";
import { inBackground } from "@/lib/in-background";
import {
  isReviewOutdated,
  type OrganizationProposal,
  type PersonalProposal,
  type ToolPermissionSave,
  toolPermissionReviewKeys,
} from "./queries";

const FALLBACK = "Couldn't save these permissions. Nothing was changed.";

/**
 * One save of a reviewed proposal. `idempotencyKey` is made once per press by the screen and kept for
 * that review, so pressing again after an answer that never arrived asks the same question and the
 * server answers what it answered the first time: never a second save.
 */
export type ApplyVariables<P> = {
  appId: string;
  proposal: P;
  reviewToken: string;
  idempotencyKey: string;
};

/**
 * After a save: the app's read-only as the server answered it, then everything about its actions read
 * again behind the screen (its page's rows, both levels' lists). The reviews are dropped, never read
 * again for a screen that is closing.
 */
function afterSave(queryClient: QueryClient, saved: ToolPermissionSave) {
  const readOnly = saved.review.readOnly?.after;
  if (readOnly !== undefined)
    queryClient.setQueryData<App[]>(appKeys.list(), (apps) =>
      apps?.map((app) =>
        app.id === saved.review.appId
          ? { ...app, organizationReadOnly: readOnly }
          : app,
      ),
    );
  queryClient.removeQueries({ queryKey: toolPermissionReviewKeys.all });
  inBackground(
    queryClient.invalidateQueries({ queryKey: appKeys.all }),
    queryClient.invalidateQueries({ queryKey: teamToolPermissionKeys.all }),
    queryClient.invalidateQueries({ queryKey: toolPermissionKeys.all }),
  );
}

/**
 * When the save was refused because something changed since the review, nothing was saved: the
 * review on screen is read again, so the person sees what it would do now and is asked again.
 */
function afterRefusal(queryClient: QueryClient, error: unknown) {
  if (isReviewOutdated(error))
    inBackground(
      queryClient.invalidateQueries({ queryKey: toolPermissionReviewKeys.all }),
    );
}

/** Save what an admin reviewed for everybody's Bots: read-only and every level, all or nothing. */
export const applyOrganizationToolPermissionsMutationOptions = (
  queryClient: QueryClient,
) =>
  mutationOptions({
    mutationFn: (
      variables: ApplyVariables<OrganizationProposal>,
    ): Promise<ToolPermissionSave> =>
      applyOrganizationToolPermissions(
        organizationId(),
        variables.appId,
        { ...variables.proposal, reviewToken: variables.reviewToken },
        { "Idempotency-Key": variables.idempotencyKey },
        { fallback: FALLBACK },
      ),
    onSuccess: (saved) => afterSave(queryClient, saved),
    onError: (error) => afterRefusal(queryClient, error),
  });

/** Save what a person reviewed for their own Bots. */
export const applyToolPermissionsMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (
      variables: ApplyVariables<PersonalProposal>,
    ): Promise<ToolPermissionSave> =>
      applyToolPermissions(
        organizationId(),
        "me",
        variables.appId,
        {
          changes: variables.proposal.changes ?? [],
          reviewToken: variables.reviewToken,
        },
        { "Idempotency-Key": variables.idempotencyKey },
        { fallback: FALLBACK },
      ),
    onSuccess: (saved) => afterSave(queryClient, saved),
    onError: (error) => afterRefusal(queryClient, error),
  });
