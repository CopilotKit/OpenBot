import { expect, test } from "bun:test";
import { isActiveApp, uniqueActivity } from "@/lib/onboarding/activity";
import { type StepId, setupProgress } from "@/lib/onboarding/steps";

test("Cloud counts Welcome without inserting it into the route's steps", () => {
  const ids: StepId[] = ["about", "apps", "task"];
  expect(setupProgress(ids, "about", true)).toEqual({ position: 2, total: 4 });
  expect(setupProgress(["welcome", "about", "task"], "welcome", false)).toEqual(
    {
      position: 1,
      total: 3,
    },
  );
  expect(ids).toEqual(["about", "apps", "task"]);
});

test("a provider appears once for each scope", () => {
  const row = { id: "ai:personal:openai", label: "ChatGPT" };
  expect(
    uniqueActivity([row, row, { ...row, id: "ai:organization:openai" }]),
  ).toHaveLength(2);
});

test("only non-revoked app connections appear", () => {
  expect(isActiveApp("gmail", [{ serverId: "gmail", revoked: true }])).toBe(
    false,
  );
  expect(isActiveApp(null, [])).toBe(false);
  expect(isActiveApp("gmail", [{ serverId: "gmail" }])).toBe(true);
});
