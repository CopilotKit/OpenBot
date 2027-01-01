import { queryOptions } from "@tanstack/react-query";
import { getRunUsage } from "@/lib/api/generated/run-usage/run-usage";
import type { GetRunUsageDays, RunUsage } from "@/lib/api/generated/model";
import { ClientError } from "@/lib/client";

/**
 * WHETHER A MEMBER WHO ISN'T AN ADMIN SEES THE WHOLE ORGANIZATION'S RUNS ON USAGE.
 *
 * An owner or an admin always does. For everyone else it is the redesign's open question Q1: until
 * it is answered, a member sees only their own runs, and the answer is this one line. The server
 * decides again either way: it refuses the organization's runs to anyone not an admin, and the page
 * then draws the person's own.
 */
export const ORG_USAGE_FOR_MEMBERS = false;

/** Whose runs: the person's own, or everybody's in the organization. */
export type RunUsageWho = "me" | "everyone";

/**
 * What a read of the runs came back as: the counts; `refused`, when the server won't show this
 * person everybody's (they aren't an admin there); or `not-served`, from an OpenBot that doesn't
 * count runs yet.
 */
export type RunUsageRead =
  | { kind: "counts"; usage: RunUsage }
  | { kind: "refused" }
  | { kind: "not-served" };

export const runUsageKeys = {
  all: ["run-usage"] as const,
  read: (organizationId: string, days: GetRunUsageDays, who: RunUsageWho) =>
    [...runUsageKeys.all, organizationId, days, who] as const,
};

/**
 * How many runs were started over the last 7 or 30 days in the organization, by day and by Bot:
 * the person's own (`me`), which anybody may read, or everybody's, which only an admin may.
 */
export function runUsageQueryOptions(
  organizationId: string,
  days: GetRunUsageDays,
  who: RunUsageWho,
) {
  return queryOptions({
    queryKey: runUsageKeys.read(organizationId, days, who),
    queryFn: async ({ signal }): Promise<RunUsageRead> => {
      try {
        const usage = await getRunUsage(
          organizationId,
          who === "me" ? { days, person: "me" } : { days },
          { signal, fallback: "Couldn't load how many runs were started." },
        );
        return { kind: "counts", usage };
      } catch (error) {
        if (!(error instanceof ClientError)) throw error;
        if (who === "everyone" && error.status === 403)
          return { kind: "refused" };
        // No such address: an OpenBot from before runs were counted.
        if (
          error.status === 404 &&
          (error.code === undefined || error.code === "NOT_FOUND")
        )
          return { kind: "not-served" };
        throw error;
      }
    },
  });
}
