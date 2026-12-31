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
 * Whether to ask at all: only where the server says the company has a license of its own
 * (`licenceStatus` on the deployment), only for an admin, and only in the organization `default`, the
 * one it is answered in. So a member, OpenBot Cloud and the OpenBot that OpenBot Desktop runs send no
 * request, and nor does an app on a server older than the field.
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
    /*
     * A connected OpenBot takes a renewed license while it runs, asking CopilotKit once an hour, so an
     * app left open reads it again as often, and when the person comes back to it. Without that, the bar
     * went on naming the old end until the page was loaded again. The days are counted here.
     */
    staleTime: 5 * 60 * 1000,
    refetchInterval: 60 * 60 * 1000,
    refetchOnWindowFocus: true,
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Where the server doesn't say from when to warn, a paid license's end is said from this many days before. */
const UNSAID_WARN_DAYS = 14;

export type LicenceStanding = {
  /** A kind this app doesn't know reads as paid, so its end is still said in time. */
  kind: "trial" | "paid" | "evaluation";
  endsAt: number;
  /** Whole days left, rounded down: 0 on the last day and after the end. */
  daysLeft: number;
  ended: boolean;
  /** From when to say that it ends; null for never. */
  warnFrom: number | null;
  /**
   * A paid license the server knows to be renewing by itself, so nothing is needed. Never from
   * `warnFrom` on: by then a renewal should have come and hasn't.
   */
  renews: boolean;
};

/** Where the license stands at `now`, by this page's clock; null where there is none, or no end. */
export function licenceStanding(
  licence:
    | Pick<Licence, "kind" | "expiresAt" | "warnFrom" | "renewsItself">
    | null
    | undefined,
  now: number,
): LicenceStanding | null {
  if (!licence || licence.kind === "none" || !licence.expiresAt) return null;
  const endsAt = Date.parse(licence.expiresAt);
  if (!Number.isFinite(endsAt)) return null;
  const kind =
    licence.kind === "trial" || licence.kind === "evaluation"
      ? licence.kind
      : "paid";
  const warnFrom = warnFromOf(licence.warnFrom, kind, endsAt);
  const ended = endsAt <= now;
  return {
    kind,
    endsAt,
    warnFrom,
    daysLeft: Math.max(0, Math.floor((endsAt - now) / DAY_MS)),
    ended,
    renews:
      kind === "paid" &&
      licence.renewsItself === true &&
      !ended &&
      (warnFrom === null || now < warnFrom),
  };
}

/**
 * From when to say the license ends: when the server says (`warnFrom`), which knows how long it was
 * issued for. A paid license can be issued for 30 days at a time and renewed, so a number of days
 * counted here could be all of its life. A server older than the field leaves it out: then a trial at
 * once, and anything else from two weeks before, as the API describes.
 */
function warnFromOf(
  said: string | null | undefined,
  kind: LicenceStanding["kind"],
  endsAt: number,
): number | null {
  if (said === null) return null;
  const from = said === undefined ? Number.NaN : Date.parse(said);
  if (Number.isFinite(from)) return from;
  return kind === "trial"
    ? Number.NEGATIVE_INFINITY
    : endsAt - UNSAID_WARN_DAYS * DAY_MS;
}

/**
 * Whether the bar at the top says it at `now`: from `warnFrom` on, and still once it has ended. Never
 * an evaluation, which OpenBot Desktop renews itself and has its own bar for.
 */
export function licenceToWarnOf(
  standing: LicenceStanding | null,
  now: number,
): boolean {
  if (!standing || standing.kind === "evaluation") return false;
  return standing.warnFrom !== null && standing.warnFrom <= now;
}
