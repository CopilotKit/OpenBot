import { queryOptions } from "@tanstack/react-query";
import { getLicence } from "@/lib/api/generated/licence/licence";
import type { Licence } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";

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
