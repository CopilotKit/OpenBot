import { queryOptions, useQuery } from "@tanstack/react-query";
import { readDeployment } from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";

/*
 * LOCAL COPY OF BOT ADMIN'S GATE, UNTIL SLICE 0 LANDS IT. Same name and meaning as slice 0's
 * `useBotAdmin()`: drop this file on rebase and import slice 0's instead.
 */

/**
 * Whether Bot Admin is offered to the person signed in (`botAdmin` on getDeployment). Like shared
 * conversations, it is the person's, not the server's: keyed by the organization, stale after a
 * minute, read again when the tab is looked at again. Closed when unsure: only `true` opens it, so
 * an older server, a field that's missing and a read that failed all hide every Bot Admin screen.
 */
export function botAdminQueryOptions() {
  const organization = currentOrganizationId();
  return queryOptions({
    queryKey: ["deployment", "bot-admin", organization ?? null] as const,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    enabled: organization !== undefined,
    queryFn: async ({ signal }): Promise<boolean> =>
      (
        (await readDeployment({
          signal,
          fallback: "Couldn't load what OpenBot offers you.",
        })) as { botAdmin?: unknown }
      ).botAdmin === true,
  });
}

/** Whether to draw anything of Bot Admin: true only once the server has said so. */
export function useBotAdmin(): boolean {
  return useQuery(botAdminQueryOptions()).data === true;
}
