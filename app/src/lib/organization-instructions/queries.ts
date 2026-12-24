import { queryOptions, useQuery } from "@tanstack/react-query";
import { getOrganizationInstructions } from "@/lib/api/generated/organization-settings/organization-settings";
import { organizationId } from "@/lib/api/request";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

/**
 * How long the organization's instructions may be, in characters, as the API counts them: Unicode
 * code points, after trimming. The same cap Claude puts on its organization instructions.
 */
export const ORGANIZATION_INSTRUCTIONS_LIMIT = 3000;

/** How long the text counts as: its characters once trimmed, an emoji counted once. */
export const instructionsLength = (text: string) => [...text.trim()].length;

export const organizationInstructionsKeys = {
  all: ["organization-instructions"] as const,
  saved: (organization: string) =>
    ["organization-instructions", organization] as const,
};

/**
 * What the organization's admins tell every Bot in it, empty for nothing. Any member reads them. Ask
 * only where the server serves them ({@link useOrganizationInstructionsServed}): elsewhere it answers 404.
 */
export const organizationInstructionsQueryOptions = () => {
  const organization = organizationId();
  return queryOptions({
    queryKey: organizationInstructionsKeys.saved(organization),
    queryFn: async ({ signal }): Promise<string> =>
      (
        await getOrganizationInstructions(organization, {
          signal,
          fallback: "Couldn't load the instructions for every Bot.",
        })
      ).instructions,
  });
};

/**
 * Whether this OpenBot keeps instructions for every Bot in an organization (`organizationInstructions`
 * on the deployment). False until the server says, and from a server that doesn't, so a newer app
 * never asks an older server.
 */
export function useOrganizationInstructionsServed(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return capabilities.data?.organizationInstructions === true;
}
