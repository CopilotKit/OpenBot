import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  createArtifactInvite,
  dismissArtifactAccessRequest,
  getArtifactSharing,
  redeemArtifactInvite,
  revokeArtifactInvite,
  setArtifactVisibility,
  shareArtifactWithPerson,
  shareArtifactWithTeam,
  unshareArtifactWithPerson,
  unshareArtifactWithTeam,
} from "@/lib/api/generated/artifact-sharing/artifact-sharing";
import type {
  ArtifactGrantRole,
  ArtifactSharing,
  ArtifactVisibilityChoice,
  CreatedArtifactInvite,
  RedeemedArtifactInvite,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { artifactKeys } from "../queries";
import { artifactSharingKeys } from "./queries";

const FALLBACK =
  "Couldn't change who this is shared with. Try again in a moment.";

/** One change to who can open an artifact. Each takes effect at once; there is no Save. */
export type SharingChange =
  | { artifactId: string; visibility: ArtifactVisibilityChoice }
  | {
      artifactId: string;
      person: { personId: string; role: ArtifactGrantRole };
    }
  | { artifactId: string; removePerson: string }
  | { artifactId: string; team: { teamId: string; role: ArtifactGrantRole } }
  | { artifactId: string; removeTeam: string }
  | { artifactId: string; removeInvite: string }
  | { artifactId: string; dismissRequest: string };

async function apply(change: SharingChange): Promise<ArtifactSharing> {
  const org = organizationId();
  const id = change.artifactId;
  const key = { "Idempotency-Key": idempotencyKey() };
  const options = { fallback: FALLBACK };
  if ("visibility" in change)
    return setArtifactVisibility(
      org,
      id,
      { visibility: change.visibility },
      key,
      options,
    );
  if ("person" in change)
    return shareArtifactWithPerson(
      org,
      id,
      change.person.personId,
      { role: change.person.role },
      key,
      options,
    );
  if ("removePerson" in change) {
    // Answers the sharing as it now is, or nothing (204) when there was nothing to take off.
    const answer = await unshareArtifactWithPerson(
      org,
      id,
      change.removePerson,
      key,
      options,
    );
    return answer ?? getArtifactSharing(org, id, options);
  }
  if ("team" in change)
    return shareArtifactWithTeam(
      org,
      id,
      change.team.teamId,
      { role: change.team.role },
      key,
      options,
    );
  if ("removeTeam" in change)
    return unshareArtifactWithTeam(org, id, change.removeTeam, key, options);
  if ("removeInvite" in change)
    return revokeArtifactInvite(org, id, change.removeInvite, key, options);
  return dismissArtifactAccessRequest(
    org,
    id,
    change.dismissRequest,
    key,
    options,
  );
}

/**
 * Somebody outside the organization opening an artifact with the code from their invitation email,
 * on the artifacts host. The answer sets that host's own cookie for this one artifact, so the
 * artifact is read again.
 */
export function redeemArtifactInviteMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      artifactId: string;
      code: string;
    }): Promise<RedeemedArtifactInvite> =>
      redeemArtifactInvite(
        { artifactId: variables.artifactId, code: variables.code },
        { "Idempotency-Key": idempotencyKey() },
        {
          fallback:
            "That code didn't work. Check it, or ask for a new invitation.",
        },
      ),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: artifactKeys.all }),
  });
}

function invalidateSharing(queryClient: QueryClient, artifactId: string) {
  void queryClient.invalidateQueries({
    queryKey: artifactSharingKeys.detail(artifactId),
  });
  // The record carries its audience, which the lists and the viewer show.
  void queryClient.invalidateQueries({ queryKey: artifactKeys.all });
}

export function changeArtifactSharingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: apply,
    onSettled: (_data, _error, change) =>
      invalidateSharing(queryClient, change.artifactId),
  });
}

/**
 * Invites somebody outside the organization by email. The answer carries the invitation's link and
 * code once, and whether the email went: where OpenBot sends no mail, the person passes the link on
 * themselves.
 */
export function inviteToArtifactMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: {
      artifactId: string;
      email: string;
    }): Promise<CreatedArtifactInvite> =>
      createArtifactInvite(
        organizationId(),
        variables.artifactId,
        { email: variables.email },
        { "Idempotency-Key": idempotencyKey() },
        {
          fallback:
            "Couldn't send that invite. Check the address and try again.",
        },
      ),
    onSettled: (_data, _error, variables) =>
      invalidateSharing(queryClient, variables.artifactId),
  });
}
