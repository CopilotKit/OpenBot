import { expect, test } from "bun:test";
import { agentKeys } from "@/lib/agents/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import {
  organizationScopedHash,
  queryClient,
  SAME_SCREEN_MS,
} from "@/query-client";

/**
 * The last of three files run in one process by query-client-put-back.test.ts, after the two that
 * changed the app's query client: it finds the client as the app makes it.
 */
test("the next file's client keys every answer under the organization it was asked in", () => {
  setCurrentOrganization("org_research");
  expect(queryClient.getDefaultOptions().queries?.queryKeyHashFn).toBe(
    organizationScopedHash,
  );
  // What organizations.test.tsx found broken after learning-offered.test.tsx.
  queryClient.setQueryData(agentKeys.list(), []);
  expect(
    queryClient.getQueryCache().find({ queryKey: agentKeys.list() })?.queryHash,
  ).toContain("org_research");
});

test("with the app's own retry rule and freshness, and no key defaults a file before it gave", () => {
  const queries = queryClient.getDefaultOptions().queries;
  expect(queries?.retry).toBe(1);
  expect(queries?.staleTime).toBe(SAME_SCREEN_MS);
  expect(queryClient.getQueryDefaults(agentKeys.list())).toEqual({});
  expect(queryClient.getMutationDefaults(["probe"])).toEqual({});
});
