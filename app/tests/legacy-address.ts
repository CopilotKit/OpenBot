import { QueryClient } from "@tanstack/react-query";
import { isRedirect } from "@tanstack/react-router";
import { redesignQueryOptions } from "@/lib/deployment/queries";

/**
 * Run the old address's real guard with the organization's answer already in, as it is after
 * the signed-in gate. Some addresses redirect immediately, others wait for the design. A missing
 * redirect or a broken guard must fail the test, not look like an address with no search.
 */
export async function redirectedBy(
  route: { options: { beforeLoad?: unknown } },
  {
    queryClient = new QueryClient(),
    redesign = false,
    params = {},
    search = {},
  }: {
    queryClient?: QueryClient;
    redesign?: boolean;
    params?: Record<string, string>;
    search?: Record<string, unknown>;
  } = {},
): Promise<{
  to?: string;
  params?: unknown;
  search?: unknown;
  replace?: boolean;
  hash?: unknown;
}> {
  queryClient.setQueryData(redesignQueryOptions().queryKey, redesign);
  const beforeLoad = route.options.beforeLoad;
  if (typeof beforeLoad !== "function") throw new Error("Missing route guard");
  try {
    await beforeLoad({ context: { queryClient }, params, search });
  } catch (error) {
    if (!isRedirect(error)) throw error;
    return error.options;
  }
  throw new Error("Expected the old address to redirect");
}
