/*
 * LOCAL COPY OF SLICE 0'S APP GATE. DROP BEFORE MERGE: rebase onto slice 0's gate and use its
 * `useBotAdmin()` instead. Same name and semantics, so nothing that calls it changes.
 */
import { queryOptions, useQuery } from "@tanstack/react-query";
import { readDeployment } from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";

/**
 * Whether the server offers Bot Admin to the person signed in, in the organization they work in
 * (`botAdmin` on getDeployment). Its own read, keyed by the organization, as shared conversations
 * are: it is the person's and the organization's, not the server's, so it can't sit on the
 * capabilities read once before sign-in.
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
        await readDeployment({
          signal,
          fallback: "Couldn't load what OpenBot offers you.",
        })
      ).botAdmin === true,
  });
}

/**
 * Whether to draw anything of Bot Admin: true only once the server has said exactly true. Closed
 * while the answer is on its way, when it couldn't be read, and wherever it says no.
 */
export function useBotAdmin(): boolean {
  return useQuery(botAdminQueryOptions()).data === true;
}
