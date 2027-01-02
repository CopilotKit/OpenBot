import { expect, test } from "bun:test";
import { invoke } from "@tauri-apps/api/core";
import { mockModuleForThisFile } from "./moduleMock";

/**
 * The first of two files run in one process by moduleMock.test.ts: it scripts the native side, as a
 * desktop test file does. Not named `.test`: it means something only beside moduleMockSecond.probe.ts.
 */
await mockModuleForThisFile("@tauri-apps/api/core", (before) => ({
  ...before,
  invoke: async () => "stand-in",
}));

test("a module replaced for this file is replaced in it", async () => {
  expect(await invoke<string>("anything")).toBe("stand-in");
});
