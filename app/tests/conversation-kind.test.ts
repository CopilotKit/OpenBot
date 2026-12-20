import { expect, test } from "bun:test";
import { opensAsGroup } from "@/lib/channels/kind";

test("a shared conversation with one Bot opens on the group screen", () => {
  expect(opensAsGroup({ agentIds: ["a"], shared: true })).toBe(true);
});
test("a conversation with one Bot that is not shared does not", () => {
  expect(opensAsGroup({ agentIds: ["a"] })).toBe(false);
  expect(opensAsGroup({ agentIds: ["a"], shared: false })).toBe(false);
});
test("two Bots open on the group screen, shared or not", () => {
  expect(opensAsGroup({ agentIds: ["a", "b"] })).toBe(true);
});
