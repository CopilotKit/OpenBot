/**
 * Home's plan chip (src/plan-chip.ts): it says only what getOrganizationPlan sent, in the web app's words, by the web
 * app's rules. The plans below are the server's own answers (api/openapi, getOrganizationPlan's examples and fields).
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { OrganizationPlan } from "../src/api/generated/model";
import { planChip } from "../src/plan-chip";
import { formatDate } from "../src/shared-copy/tool-name";

const ROOT = join(import.meta.dir, "..", "..");

const base: OrganizationPlan = {
  required: true,
  status: "free",
  trialEndsAt: null,
  renewsAt: null,
  addCardUrl: null,
};

test("on the free trial it shows the exact count out of the limit, and says the web app's count aloud", () => {
  const chip = planChip({
    ...base,
    freeRunsUsedPercent: 42,
    freeRunsUsed: 212,
    freeRunsLimit: 500,
  });
  expect(chip).toEqual({
    label: "Free trial",
    what: "212 / 500 runs",
    percent: 42,
    attention: false,
    spoken: "Free trial, 212 of 500 Bot runs used",
  });
});

test("an older server that sends the percentage alone gets the percentage, never a made-up limit", () => {
  const chip = planChip({ ...base, freeRunsUsedPercent: 42 });
  expect(chip?.what).toBe("42% used");
  expect(chip?.spoken).toBe("Free trial, 42% used");
});

test("from 80% used with no card saved it says the trial is ending and how many runs are left", () => {
  const low = {
    ...base,
    freeRunsUsedPercent: 90,
    freeRunsUsed: 450,
    freeRunsLimit: 500,
  };
  expect(planChip(low)).toMatchObject({
    label: "Trial ending",
    what: "50 left",
    attention: true,
  });
  // A saved card means nobody's runs stop: no alarm, the plain count.
  expect(planChip({ ...low, cardOnFile: true })).toMatchObject({
    label: "Free trial",
    what: "450 / 500 runs",
    attention: false,
  });
});

test("every free run used: Trial ended, with the allowance the server sends only then", () => {
  expect(
    planChip({
      ...base,
      status: "none",
      freeRunsUsedPercent: 100,
      freeRunsAllowance: 500,
    }),
  ).toMatchObject({
    label: "Trial ended",
    what: "500 / 500 runs",
    percent: 100,
  });
  // None with no allowance (no free runs here, or the plan ended) is not a trial: nothing.
  expect(planChip({ ...base, status: "none" })).toBeNull();
});

test("a trial ending on a date shows and speaks the phone's month and day, with no ring", () => {
  const end = new Date(2027, 0, 5, 0, 15);
  const date = formatDate(end, { month: "short", day: "numeric" });
  const trial = { ...base, status: "trialing" } as const;
  expect(planChip({ ...trial, trialEndsAt: end.toISOString() })).toMatchObject({
    what: `Ends ${date}`,
    spoken: `Free trial, Ends ${date}`,
    percent: null,
  });
  expect(planChip({ ...trial, trialEndsAt: "invalid" })).toBeNull();
});

test("nothing where no plan is needed, on the plan, behind on a payment, unknown, or before it is read", () => {
  expect(
    planChip({ ...base, required: false, status: "not_required" }),
  ).toBeNull();
  for (const status of ["active", "past_due", "unknown"])
    expect(planChip({ ...base, status, freeRunsUsedPercent: 10 })).toBeNull();
  expect(planChip(null)).toBeNull();
  expect(planChip(undefined)).toBeNull();
});

test("the web app's Settings count and the phone's chip are the same words, from shared/", () => {
  const web = readFileSync(join(ROOT, "app/src/lib/plan/words.ts"), "utf8");
  expect(web).toContain(
    'export { runsUsed, trialUsed } from "@openbot/shared/plan-meter-words"',
  );
  expect(readFileSync(join(ROOT, "mobile/app/home.tsx"), "utf8")).toContain(
    "<HomePlanChip",
  );
});
