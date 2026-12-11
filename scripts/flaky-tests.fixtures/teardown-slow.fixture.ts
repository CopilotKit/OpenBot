import { afterAll, expect, test } from "bun:test";

// A file whose tests all pass and whose teardown (a browser closing on a loaded runner, say) runs
// past the hook's time: bun fails the run with an "(unnamed)" failure tied to no test.
afterAll(async () => {
  await new Promise((done) => setTimeout(done, 5_500));
});

test("a teardown group > passes before its slow teardown", () => {
  expect(1 + 1).toBe(2);
});
