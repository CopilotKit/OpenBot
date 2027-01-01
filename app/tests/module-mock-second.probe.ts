import { expect, test } from "bun:test";
import { markFor } from "@/lib/marks";
import { newId } from "@/lib/new-id";

/**
 * The second of two files run in one process by module-mocks-put-back.test.ts, after
 * module-mock-first.probe.ts: what that file replaced is back as it found it.
 */
test("the next file finds the app's module as it was", () => {
  expect(newId()).not.toBe("stand-in");
});

test("and the preload's stand-in, not the first file's", () => {
  // The preload draws no brand mark in any test (app/tests/preload.ts).
  expect(markFor("openai")).toBeNull();
});
