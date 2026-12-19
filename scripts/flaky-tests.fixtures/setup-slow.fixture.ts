import { beforeAll, expect, test } from "bun:test";

// A file whose setup runs past the hook's time: none of its tests can be trusted, so the run fails.
beforeAll(async () => {
  await new Promise((done) => setTimeout(done, 5_500));
});

test("a setup group > never runs on a setup that did not finish", () => {
  expect(1 + 1).toBe(2);
});
