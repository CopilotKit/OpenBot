import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  createArtifactInvite,
  dismissArtifactAccessRequest,
  redeemArtifactInvite,
  requestArtifactAccess,
  revokeArtifactInvite,
  setArtifactVisibility,
  shareArtifactWithPerson,
  shareArtifactWithTeam,
  unshareArtifactWithPerson,
  unshareArtifactWithTeam,
  updateArtifactPolicy,
} from "@/lib/api/generated/artifact-sharing/artifact-sharing";
import type {
  ArtifactAccessRequested,
  ArtifactGrantRole,
  ArtifactVisibilityChoice,
  CreateArtifactInviteRequest,
  CreatedArtifactInvite,
  RedeemedArtifactInvite,
  RequestArtifactAccessRequest,
  UpdateArtifactPolicyRequest,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import {
  type ArtifactPolicy,
  type ArtifactSharing,
  artifactSharingKeys,
} from "./queries";

/** Which artifact a write is about: the organization it belongs to, and its id. */
export type ArtifactRef = { organizationId: string; artifactId: string };

/** What changing the artifact policy takes: the settings sent; the rest stay as they are. */
export type ArtifactPolicyChange = UpdateArtifactPolicyRequest;

const FALLBACK = "Couldn't change who can see this artifact. Try again.";

/** A fresh key for each write a person asks for. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/**
 * Everything read about artifacts, read again: a change to who can see one shows on its sharing,
 * on the artifact itself, and in what is shared with whom.
 */
const invalidateArtifacts = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: artifactSharingKeys.all });

/** Set who an artifact is open to: only people with access, everyone in the organization, or anyone with the link. */
export function setArtifactVisibilityMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (
      variables: ArtifactRef & { visibility: ArtifactVisibilityChoice },
    ): Promise<ArtifactSharing> =>
      setArtifactVisibility(
        variables.organizationId,
        variables.artifactId,
        { visibility: variables.visibility },
        once(),
        { fallback: FALLBACK },
      ),
    onSuccess: () => invalidateArtifacts(queryClient),
  });
}

/** Share an artifact with a member of its organization as a viewer or an editor, or change their role. */
export function shareArtifactWithPersonMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (
      variables: ArtifactRef & { personId: string; role: ArtifactGrantRole },
    ): Promise<ArtifactSharing> =>
      shareArtifactWithPerson(
        variables.organizationId,
        variables.artifactId,
        variables.personId,
        { role: variables.role },
        once(),
        { fallback: FALLBACK },
      ),
    onSuccess: () => invalidateArtifacts(queryClient),
  });
}

/**
 * Stop sharing an artifact with a person. Undefined when the person took away their own access and
 * can no longer view it (the API's 204).
 */
export function unshareArtifactWithPersonMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (
      variables: ArtifactRef & { personId: string },
    ): Promise<ArtifactSharing | undefined> =>
      (await unshareArtifactWithPerson(
        variables.organizationId,
        variables.artifactId,
        variables.personId,
        once(),
        { fallback: FALLBACK },
      )) ?? undefined,
    onSuccess: () => invalidateArtifacts(queryClient),
  });
}

/** Share an artifact with a team of its organization as a viewer or an editor, or change its role. */
export function shareArtifactWithTeamMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (
      variables: ArtifactRef & { teamId: string; role: ArtifactGrantRole },
    ): Promise<ArtifactSharing> =>
      shareArtifactWithTeam(
        variables.organizationId,
        variables.artifactId,
        variables.teamId,
        { role: variables.role },
        once(),
        { fallback: FALLBACK },
      ),
    onSuccess: () => invalidateArtifacts(queryClient),
  });
}

/** Stop sharing an artifact with a team. */
export function unshareArtifactWithTeamMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (
      variables: ArtifactRef & { teamId: string },
    ): Promise<ArtifactSharing> =>
      unshareArtifactWithTeam(
        variables.organizationId,
        variables.artifactId,
        variables.teamId,
        once(),
        { fallback: FALLBACK },
      ),
    onSuccess: () => invalidateArtifacts(queryClient),
  });
}

/**
 * Invite somebody outside the organization by email. The answer carries the link and code this once,
 * so the person can pass it on themselves when the email wasn't sent.
 */
export function createArtifactInviteMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (
      variables: ArtifactRef & { invite: CreateArtifactInviteRequest },
    ): Promise<CreatedArtifactInvite> =>
      createArtifactInvite(
        variables.organizationId,
        variables.artifactId,
        variables.invite,
        once(),
        { fallback: "Couldn't send the invitation. Try again." },
      ),
    onSuccess: () => invalidateArtifacts(queryClient),
  });
}

/** Take back an outside invitation. If its code was used, that person's access ends at once. */
export function revokeArtifactInviteMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (
      variables: ArtifactRef & { inviteId: string },
    ): Promise<ArtifactSharing> =>
      revokeArtifactInvite(
        variables.organizationId,
        variables.artifactId,
        variables.inviteId,
        once(),
        { fallback: FALLBACK },
      ),
    onSuccess: () => invalidateArtifacts(queryClient),
  });
}

/** Turn down a request for access without sharing. Saying yes is sharing with the person. */
export function dismissArtifactAccessRequestMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: (
      variables: ArtifactRef & { requestId: string },
    ): Promise<ArtifactSharing> =>
      dismissArtifactAccessRequest(
        variables.organizationId,
        variables.artifactId,
        variables.requestId,
        once(),
        { fallback: FALLBACK },
      ),
    onSuccess: () => invalidateArtifacts(queryClient),
  });
}

/**
 * Ask an artifact's owner for access. The answer says nothing about the artifact, so there is
 * nothing to read again: the person still can't see it until it is shared with them.
 */
export function requestArtifactAccessMutationOptions() {
  return mutationOptions({
    mutationFn: (
      variables: ArtifactRef & { request: RequestArtifactAccessRequest },
    ): Promise<ArtifactAccessRequested> =>
      requestArtifactAccess(
        variables.organizationId,
        variables.artifactId,
        variables.request,
        once(),
        { fallback: "Couldn't ask for access. Try again." },
      ),
  });
}

/** Change the organization's artifact policy. Admins only. */
export function updateArtifactPolicyMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (change: ArtifactPolicyChange): Promise<ArtifactPolicy> =>
      updateArtifactPolicy(organizationId(), change, once(), {
        fallback: "Couldn't save the artifact settings. Try again.",
      }),
    // What every artifact's sharing offers follows the policy, so all of it is read again.
    onSuccess: () => invalidateArtifacts(queryClient),
  });
}

/**
 * Open an artifact with an invitation's code, on the artifacts address. The answer sets the cookie
 * that lets this browser view it, so everything read about artifacts is read again with it.
 */
export function redeemArtifactInviteMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      artifactId: string;
      code: string;
    }): Promise<RedeemedArtifactInvite> =>
      redeemArtifactInvite(variables, once(), {
        fallback: "Couldn't open the artifact with this code. Try again.",
      }),
    onSuccess: () => invalidateArtifacts(queryClient),
  });
}
