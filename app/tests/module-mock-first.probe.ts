import { expect, test } from "bun:test";
import { markFor } from "@/lib/marks";
import { newId } from "@/lib/new-id";
import { mockModuleForThisFile } from "./module-mock";

/**
 * The first of two files run in one process by module-mocks-put-back.test.ts: it replaces a module
 * of the app's own, and one the preload already replaced for every file, as a test file does. Not
 * named `.test`: it means something only beside module-mock-second.probe.ts.
 */
await mockModuleForThisFile("@/lib/new-id", (before) => ({
  ...before,
  newId: () => "stand-in",
}));
await mockModuleForThisFile("@/lib/marks", (before) => ({
  ...before,
  markFor: () => "data:image/svg+xml,stand-in",
}));

test("a module replaced for this file is replaced in it", () => {
  expect(newId()).toBe("stand-in");
  expect(markFor("openai")).toBe("data:image/svg+xml,stand-in");
});
