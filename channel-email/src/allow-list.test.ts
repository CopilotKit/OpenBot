import { expect, test } from "bun:test";
import { createAllowList } from "./allow-list";

test("allow-list is case-insensitive", () => {
  const allow = createAllowList(["Owner@Example.com"]);
  expect(allow.has("owner@example.com")).toBe(true);
  expect(allow.has("other@example.com")).toBe(false);
  allow.add("Other@Example.com");
  expect(allow.has("other@example.com")).toBe(true);
  expect(allow.size()).toBe(2);
});
