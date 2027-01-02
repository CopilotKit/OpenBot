import { expect, test } from "bun:test";
import { invoke } from "@tauri-apps/api/core";

/**
 * The second of two files run in one process by moduleMock.test.ts, after moduleMockFirst.probe.ts:
 * the native side it scripted is gone, and `invoke` is Tauri's own again, which has no native side
 * to reach under bun.
 */
test("the next file finds the module as it was", async () => {
  let answer: unknown;
  try {
    answer = await invoke("anything");
  } catch {
    answer = "no native side";
  }
  expect(answer).not.toBe("stand-in");
});
