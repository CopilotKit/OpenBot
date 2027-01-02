import { expect, test } from "bun:test";
import { agentKeys } from "@/lib/agents/queries";
import { queryClient } from "@/query-client";

/**
 * The first of three files run in one process by query-client-put-back.test.ts: it changes the
 * app's query client in a test and leaves it changed, as memory-paging.test.tsx and
 * memory-prompt-import.test.tsx did. Not named `.test`: it means something only beside the other two.
 */
test("a test changes the app's query client and leaves it so", () => {
  // Replaced whole, the app's `queryKeyHashFn` with it, as `setDefaultOptions` does.
  queryClient.setDefaultOptions({ queries: { retry: false } });
  queryClient.setQueryDefaults(agentKeys.list(), { staleTime: 123_456 });
  queryClient.setMutationDefaults(["probe"], { retry: 7 });
  expect(queryClient.getDefaultOptions()).toEqual({
    queries: { retry: false },
  });
  expect(queryClient.getQueryDefaults(agentKeys.list())).toEqual({
    staleTime: 123_456,
  });
});
