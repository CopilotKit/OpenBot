/*
 * LOCAL COPY OF SLICE 0'S GATE, NEVER MERGED. Bot Admin's app flag is `getDeployment.botAdmin`, read
 * through `useBotAdmin()`, which slice 0 owns. Until its pull request lands, slice 9's learned/ root
 * reads this copy under the same name and the same meaning, and the copy is dropped at the rebase onto
 * slice 0.
 */
import { queryOptions, useQuery } from "@tanstack/react-query";
import { readDeployment } from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";

/**
 * Whether Bot Admin is offered to the person signed in, in the organization they work in. Closed when
 * unsure: absent, false, not answered yet or not readable all read as no, as shared conversations do.
 */
export function botAdminQueryOptions() {
  const organization = currentOrganizationId();
  return queryOptions({
    queryKey: ["deployment", "bot-admin", organization ?? null] as const,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    enabled: organization !== undefined,
    queryFn: async ({ signal }): Promise<boolean> => {
      const deployment: Record<string, unknown> = {
        ...(await readDeployment({
          signal,
          fallback: "Couldn't load what OpenBot offers you.",
        })),
      };
      return deployment.botAdmin === true;
    },
  });
}

/** Whether to draw anything of Bot Admin: true only once the server has said exactly true. */
export function useBotAdmin(): boolean {
  return useQuery(botAdminQueryOptions()).data === true;
}
