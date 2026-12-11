import { expect, test } from "bun:test";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";

/**
 * Every test file starts with the app's one query client empty (tests/preload.ts), whatever the file
 * before it left there. bot-change-only-what-changed.test.tsx failed after host-token-admin.test.tsx
 * in one process, reading the deployment answer that file had left as this server's.
 *
 * Run after a file that leaves something read (this file leaves a deployment answer itself, for
 * whichever file runs next):
 *
 *   bun test app/tests/host-token-admin.test.tsx app/tests/query-client-fresh-per-file.test.ts
 */

test("a test file starts with nothing read, whatever ran before it", () => {
  expect(queryClient.getQueryCache().getAll()).toEqual([]);
});

test("a test reads the deployment answer", () => {
  queryClient.setQueryData(deploymentKeys.capabilities(), { edition: "team" });
});

test("and the next test in the same file still holds it: a file is one page", () => {
  expect(
    queryClient.getQueryData<unknown>(deploymentKeys.capabilities()),
  ).toEqual({
    edition: "team",
  });
});
