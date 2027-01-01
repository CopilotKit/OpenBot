import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  applyOrganizationToolPermissions,
  applyToolPermissions,
  reviewOrganizationToolPermissions,
  reviewToolPermissions,
} from "@/lib/api/generated/approval-rules/approval-rules";
import type {
  App,
  OrganizationToolPermissionChange,
  OrganizationToolPermissionGroupChange,
  ToolPermissionChange,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { teamToolPermissionKeys, toolPermissionKeys } from "@/lib/approvals";
import { appKeys } from "@/lib/apps/queries";
import { inBackground } from "@/lib/in-background";
import {
  isReviewOutdated,
  type OrganizationProposal,
  type PersonalProposal,
  type ToolPermissionSave,
  type ToolPermissionScope,
  toolPermissionReviewKeys,
} from "./queries";
import type { GroupChange } from "./groups";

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
  const kinds = saved.review.groups;
  const blockedGroups = kinds
    ? kinds.filter((kind) => kind.after).map((kind) => kind.group)
    : undefined;
  if (readOnly !== undefined || blockedGroups !== undefined)
    queryClient.setQueryData<App[]>(appKeys.list(), (apps) =>
      apps?.map((app) =>
        app.id === saved.review.appId
          ? {
              ...app,
              ...(readOnly === undefined
                ? {}
                : { organizationReadOnly: readOnly }),
              ...(blockedGroups === undefined
                ? {}
                : { organizationBlockedGroups: blockedGroups }),
            }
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

/**
 * One kind of action switched on or off, at one scope: the levels its switch sends, or for everybody
 * on a server that keeps kinds turned off, the kind's own setting.
 */
export type SwitchGroupVariables = {
  scope: ToolPermissionScope;
  appId: string;
  changes: GroupChange[];
  /** For everybody: the kind turned off (blocked) or back on, a setting of its own. */
  kind?: OrganizationToolPermissionGroupChange;
};

/** Review the changes, then save exactly that review with its token. */
async function reviewThenApply({
  scope,
  appId,
  changes,
  kind,
}: SwitchGroupVariables): Promise<ToolPermissionSave> {
  const reviewFallback = {
    fallback: "Couldn't work out what this would change.",
  };
  if (scope === "organization") {
    const proposal = kind
      ? { groups: [kind] }
      : { changes: changes as OrganizationToolPermissionChange[] };
    const review = await reviewOrganizationToolPermissions(
      organizationId(),
      appId,
      proposal,
      { "Idempotency-Key": idempotencyKey() },
      reviewFallback,
    );
    return applyOrganizationToolPermissions(
      organizationId(),
      appId,
      { ...proposal, reviewToken: review.reviewToken },
      { "Idempotency-Key": idempotencyKey() },
      { fallback: FALLBACK },
    );
  }
  const proposal = { changes: changes as ToolPermissionChange[] };
  const review = await reviewToolPermissions(
    organizationId(),
    "me",
    appId,
    proposal,
    { "Idempotency-Key": idempotencyKey() },
    reviewFallback,
  );
  return applyToolPermissions(
    organizationId(),
    "me",
    appId,
    { ...proposal, reviewToken: review.reviewToken },
    { "Idempotency-Key": idempotencyKey() },
    { fallback: FALLBACK },
  );
}

/**
 * A kind of action's switch on a connector's page: Off blocks every action of the kind, On puts each
 * back to its default, at the page's scope. The person acts for themselves, so there is no card to
 * press: the same review the card would show is worked out, then saved with its token at once.
 *
 * When something changed between the two (REVIEW_OUTDATED, nothing saved), it reviews once more and
 * saves that. A second refusal is the answer, shown under the switches.
 */
export const switchActionGroupMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async (
      variables: SwitchGroupVariables,
    ): Promise<ToolPermissionSave> => {
      try {
        return await reviewThenApply(variables);
      } catch (error) {
        if (!isReviewOutdated(error)) throw error;
        return reviewThenApply(variables);
      }
    },
    onSuccess: (saved) => afterSave(queryClient, saved),
    onError: (error) => afterRefusal(queryClient, error),
  });
