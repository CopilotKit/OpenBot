/**
 * Who an artifact is shared with, and the writes the Share dialog makes.
 *
 * PROVISIONAL. Sharing's own data layer lands in `lib/artifacts/sharing/` with the artifact-sharing
 * area of the API (`api/openapi/artifact-sharing.yaml`). Until then the Share dialog reads and writes
 * through these, in the shapes agreed for that area, and the test servers answer in exactly these
 * shapes. When it lands, the dialog's imports move to `@/lib/artifacts/sharing/queries` and
 * `@/lib/artifacts/sharing/mutations` and this file goes.
 */
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import {
  type ApiRequestOptions,
  apiRequest,
  idempotencyKey,
  organizationId,
} from "@/lib/api/request";
import { artifactKeys } from "./queries";
import type { ArtifactVisibility } from "./types";

export type ArtifactRole = "viewer" | "editor";

export type ArtifactPersonGrant = {
  personId: string;
  name: string | null;
  email: string;
  image: string | null;
  role: ArtifactRole;
};

export type ArtifactTeamGrant = {
  teamId: string;
  name: string;
  memberCount: number;
  role: ArtifactRole;
};

/** Somebody outside the organization, invited by address. They open it with a one-time code. */
export type ArtifactInvite = {
  id: string;
  email: string;
  /** Outside people only ever view. */
  role: "viewer";
  expiresAt: string;
};

export type ArtifactSharing = {
  visibility: ArtifactVisibility;
  /** False when an admin turned links anyone can open off for the organization. */
  publicLinksAllowed: boolean;
  /** Whether outside people may be invited by address here. */
  invitesAllowed: boolean;
  /** The version the link shows, or null when it follows the newest. */
  sharedVersion: number | null;
  latestVersion: number;
  link: string;
  /** Whether the person asking may change any of this. */
  canShare: boolean;
  people: ArtifactPersonGrant[];
  teams: ArtifactTeamGrant[];
  invites: ArtifactInvite[];
};

type SharingResponse = { sharing: ArtifactSharing };

const path = (artifactId: string) =>
  `/api/v2/organizations/${encodeURIComponent(organizationId())}/artifacts/${encodeURIComponent(artifactId)}`;

const FALLBACK =
  "Couldn't change who this is shared with. Try again in a moment.";

function write(
  url: string,
  method: string,
  body?: unknown,
  options?: ApiRequestOptions,
): Promise<SharingResponse> {
  return apiRequest(url, {
    fallback: FALLBACK,
    ...options,
    method,
    headers: {
      "Idempotency-Key": idempotencyKey(),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export const artifactSharingKeys = {
  all: ["artifact-sharing"] as const,
  detail: (artifactId: string) =>
    ["artifact-sharing", "detail", artifactId] as const,
};

export function artifactSharingQueryOptions(artifactId: string) {
  return queryOptions({
    queryKey: artifactSharingKeys.detail(artifactId),
    queryFn: async ({ signal }): Promise<ArtifactSharing> =>
      (
        await apiRequest<SharingResponse>(`${path(artifactId)}/sharing`, {
          method: "GET",
          signal,
          fallback: "Couldn't load who this is shared with.",
        })
      ).sharing,
  });
}

function invalidate(queryClient: QueryClient, artifactId: string) {
  void queryClient.invalidateQueries({
    queryKey: artifactSharingKeys.detail(artifactId),
  });
  // The artifact's record carries its audience, which the lists and the Share button show.
  void queryClient.invalidateQueries({ queryKey: artifactKeys.all });
}

export type SharingChange =
  | { artifactId: string; visibility: ArtifactVisibility }
  | { artifactId: string; sharedVersion: number | null }
  | { artifactId: string; person: { personId: string; role: ArtifactRole } }
  | { artifactId: string; removePerson: string }
  | { artifactId: string; team: { teamId: string; role: ArtifactRole } }
  | { artifactId: string; removeTeam: string }
  | { artifactId: string; invite: string }
  | { artifactId: string; removeInvite: string };

/** One change to who can open an artifact. Each takes effect at once; there is no Save. */
export function changeArtifactSharingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (change: SharingChange): Promise<ArtifactSharing> => {
      const at = path(change.artifactId);
      const enc = encodeURIComponent;
      if ("visibility" in change)
        return (
          await write(`${at}/sharing`, "PATCH", {
            visibility: change.visibility,
          })
        ).sharing;
      if ("sharedVersion" in change)
        return (
          await write(`${at}/sharing`, "PATCH", {
            sharedVersion: change.sharedVersion,
          })
        ).sharing;
      if ("person" in change)
        return (
          await write(
            `${at}/grants/people/${enc(change.person.personId)}`,
            "PUT",
            { role: change.person.role },
          )
        ).sharing;
      if ("removePerson" in change)
        return (
          await write(
            `${at}/grants/people/${enc(change.removePerson)}`,
            "DELETE",
          )
        ).sharing;
      if ("team" in change)
        return (
          await write(`${at}/grants/teams/${enc(change.team.teamId)}`, "PUT", {
            role: change.team.role,
          })
        ).sharing;
      if ("removeTeam" in change)
        return (
          await write(`${at}/grants/teams/${enc(change.removeTeam)}`, "DELETE")
        ).sharing;
      if ("invite" in change)
        return (
          await write(
            `${at}/invites`,
            "POST",
            { email: change.invite },
            {
              fallback:
                "Couldn't send that invite. Check the address and try again.",
            },
          )
        ).sharing;
      return (
        await write(`${at}/invites/${enc(change.removeInvite)}`, "DELETE")
      ).sharing;
    },
    onSettled: (_data, _error, change) =>
      invalidate(queryClient, change.artifactId),
  });
}
