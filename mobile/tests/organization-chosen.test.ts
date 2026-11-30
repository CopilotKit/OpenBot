/**
 * The pick of another organization, said to every screen (src/organization-chosen.ts), and the two places that
 * depend on it: the request that makes the pick, and the hook every screen reads with.
 */

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  onOrganizationChosen,
  organizationChosenTimes,
  reportOrganizationChosen,
} from "../src/organization-chosen";

const source = (file: string) =>
  readFileSync(join(import.meta.dir, "..", file), "utf8");

test("each pick is heard, and counted", () => {
  const before = organizationChosenTimes();
  let heard = 0;
  const stop = onOrganizationChosen(() => {
    heard += 1;
  });
  reportOrganizationChosen();
  reportOrganizationChosen();
  expect(heard).toBe(2);
  expect(organizationChosenTimes()).toBe(before + 2);
  stop();
  reportOrganizationChosen();
  expect(heard).toBe(2);
  expect(organizationChosenTimes()).toBe(before + 3);
});

test("a listener that stops hearing while a pick is said doesn't stop the others", () => {
  let second = 0;
  const stopFirst = onOrganizationChosen(() => stopFirst());
  const stopSecond = onOrganizationChosen(() => {
    second += 1;
  });
  reportOrganizationChosen();
  expect(second).toBe(1);
  stopSecond();
});

test("picking an organization says so, once the pick is kept", () => {
  // The request needs a phone, so its source is read: the pick is reported after it is made, never before.
  const request = source("src/api/request.ts");
  const picked = request.indexOf("await organizations.choose(");
  const said = request.indexOf("reportOrganizationChosen();");
  expect(picked).toBeGreaterThan(0);
  expect(said).toBeGreaterThan(picked);
});

test("every screen's read starts again on a pick, and an answer from before it is dropped", () => {
  const hook = source("src/use-load.ts");
  expect(hook).toContain("onOrganizationChosen");
  expect(hook).toContain("if (asked !== organizationChosenTimes()) return;");
});
