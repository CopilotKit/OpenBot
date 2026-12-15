import { expect, test } from "bun:test";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";

/**
 * Every test starts with the app's one query client empty (tests/preload.ts), whatever the test or
 * file before it left there. bot-change-only-what-changed.test.tsx failed after host-token-admin.test.tsx
 * in one process, reading the deployment answer that file had left as this server's; and the nightly
 * shuffled run (shuffled-tests.yml) runs a file's tests in any order.
 *
 * Each test here finds the client empty and leaves a deployment answer in it, so whichever runs
 * second, in this file or after another file, proves the one before it was not kept:
 *
 *   bun test app/tests/host-token-admin.test.tsx app/tests/query-client-fresh-per-file.test.ts
 *   bun test --seed=1 app/tests/query-client-fresh-per-file.test.ts
 */

function startsEmptyAndLeavesAnAnswer() {
  expect(queryClient.getQueryCache().getAll()).toEqual([]);
  queryClient.setQueryData(deploymentKeys.capabilities(), { edition: "team" });
  // Within the test, what it read is held: a test is one page.
  expect(
    queryClient.getQueryData<unknown>(deploymentKeys.capabilities()),
  ).toEqual({ edition: "team" });
}

test("a test starts with nothing read, whatever ran before it", () => {
  startsEmptyAndLeavesAnAnswer();
});

test("and so does the next, whatever the one before it read", () => {
  startsEmptyAndLeavesAnAnswer();
});
