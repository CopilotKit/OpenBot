import { queryOptions } from "@tanstack/react-query";
import { getLicence } from "@/lib/api/generated/licence/licence";
import type { Licence } from "@/lib/api/generated/model";
import { DEPLOYMENT_ORGANIZATION, organizationId } from "@/lib/api/request";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { ClientError } from "@/lib/client";
import { currentOrganizationId } from "@/lib/organizations/current";

/**
 * The license an OpenBot a company runs itself works under, for its admins (`getLicence`): a trial
 * or paid, and when it ends. OpenBot Desktop's own free license is another thing, read from the
 * desktop app (`lib/desktop/queries.ts`).
 */
export type { Licence };

export const licenceKeys = {
  all: ["licence"] as const,
  status: () => ["licence", "status"] as const,
};

/**
 * Whether to ask at all: only where the server says there is a license to read (`licenceStatus` on
 * the deployment), only for an admin, and only in the organization `default`, the one it is answered
 * in. So a member, OpenBot Cloud and the OpenBot that OpenBot Desktop runs send no request, and nor
 * does an app on a server older than the field.
 */
export function asksForLicence(
  capabilities: { licenceStatus?: boolean } | undefined,
  role: string | null | undefined,
  organization: string | undefined = currentOrganizationId(),
): boolean {
  return (
    capabilities?.licenceStatus === true &&
    isOrganizationAdmin(role) &&
    organization === DEPLOYMENT_ORGANIZATION
  );
}

/** The server's answer, or null from a server that turns out to have no such address. */
export function licenceQueryOptions() {
  return queryOptions({
    queryKey: licenceKeys.status(),
    queryFn: async ({ signal }): Promise<Licence | null> => {
      try {
        return await getLicence(organizationId(), {
          signal,
          fallback: "Couldn't load your license.",
        });
      } catch (error) {
        if (error instanceof ClientError && error.status === 404) return null;
        throw error;
      }
    },
    // The server reads a new key when it starts, and the days are counted here.
    staleTime: 60 * 60 * 1000,
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** A paid license's end is said from this many days before it. A trial's is said every day. */
export const PAID_WARN_DAYS = 30;

export type LicenceStanding = {
  /** A kind this app doesn't know reads as paid, so its end is still said in time. */
  kind: "trial" | "paid" | "evaluation";
  endsAt: number;
  /** Whole days left, rounded down: 0 on the last day and after the end. */
  daysLeft: number;
  ended: boolean;
};

/** Where the license stands at `now`, by this page's clock; null where there is none, or no end. */
export function licenceStanding(
  licence: Pick<Licence, "kind" | "expiresAt"> | null | undefined,
  now: number,
): LicenceStanding | null {
  if (!licence || licence.kind === "none" || !licence.expiresAt) return null;
  const endsAt = Date.parse(licence.expiresAt);
  if (!Number.isFinite(endsAt)) return null;
  return {
    kind:
      licence.kind === "trial" || licence.kind === "evaluation"
        ? licence.kind
        : "paid",
    endsAt,
    daysLeft: Math.max(0, Math.floor((endsAt - now) / DAY_MS)),
    ended: endsAt <= now,
  };
}

/**
 * Whether the bar at the top says it: a trial every day, a paid license from 30 days before the end,
 * and either once it has ended. Never an evaluation, which OpenBot Desktop renews itself.
 */
export function licenceToWarnOf(standing: LicenceStanding | null): boolean {
  if (!standing || standing.kind === "evaluation") return false;
  return standing.kind === "trial" || standing.daysLeft <= PAID_WARN_DAYS;
}
