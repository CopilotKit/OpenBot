import { beforeAll, expect, test } from "bun:test";
import { queryClient } from "@/query-client";

/**
 * The second of three files run in one process by query-client-put-back.test.ts: it changes the
 * app's query client in its `beforeAll`, where only its first test would get the change. Its test
 * fails, saying so, rather than running without it.
 */
beforeAll(() => {
  queryClient.setDefaultOptions({ queries: { retry: false } });
});

test("a change made in beforeAll reaches no test", () => {
  expect(queryClient.getDefaultOptions().queries?.retry).toBe(false);
});
