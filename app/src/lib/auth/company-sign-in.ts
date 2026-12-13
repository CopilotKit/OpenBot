import { queryOptions } from "@tanstack/react-query";
import type { CompanySignIn } from "@/lib/api/generated/model";
import { getCompanySignIn } from "@/lib/api/generated/people/people";
import { organizationId } from "@/lib/api/request";

export const companySignInKeys = {
  all: ["company-sign-in"] as const,
  mine: () => ["company-sign-in", "me"] as const,
};

/**
 * Whether there is a company sign-in to ask about: only in the team edition, and not where people sign in with
 * their CopilotKit account (`hostedSignIn`, OpenBot Cloud), where no organization has one of its own. The personal
 * edition has no company sign-in, and its server has no such route (a 404 by design, `edition-routes.ts`), so
 * asking there failed on every visit to Settings. Capabilities not known yet count as no.
 */
export function asksCompanySignIn(
  capabilities: { edition?: string; hostedSignIn?: boolean } | undefined,
): boolean {
  return capabilities?.edition === "team" && capabilities.hostedSignIn !== true;
}

/**
 * Whether this organization requires its members to sign in through their company, whether the person has, and the
 * providers that count for it. The server answers it even while it holds them out (`heldOutBySso`), so the page that
 * says they are held out can offer the way in.
 */
export function companySignInQueryOptions() {
  return queryOptions({
    queryKey: companySignInKeys.mine(),
    queryFn: ({ signal }): Promise<CompanySignIn> =>
      getCompanySignIn(organizationId(), "me", {
        signal,
        fallback: "Couldn't check your company sign-in.",
      }),
  });
}
