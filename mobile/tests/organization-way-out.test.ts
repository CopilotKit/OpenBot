/**
 * The way out of an organization from the phone (src/organization.ts): which one a row on Account offers when it is
 * swiped, and that the person's organizations are read again once one of them is gone.
 */

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createOrganizationChoice,
  type ListedOrganization,
  wayOut,
} from "../src/organization";

const source = (...parts: string[]) =>
  readFileSync(join(import.meta.dir, "..", ...parts), "utf8");

const organization = (
  change: Partial<ListedOrganization>,
): ListedOrganization => ({
  id: "org_work",
  name: "Work",
  role: "member",
  personal: false,
  ...change,
});

test("an owner deletes an organization, and anybody else leaves it", () => {
  expect(wayOut(organization({ role: "owner" }))).toBe("delete");
  expect(wayOut(organization({ role: "admin" }))).toBe("leave");
  expect(wayOut(organization({ role: "member" }))).toBe("leave");
  // A role this app doesn't know is a member's.
  expect(wayOut(organization({ role: "auditor" }))).toBe("leave");
});

test("a person's own organization has no way out, whatever their role in it", () => {
  expect(wayOut(organization({ personal: true, role: "owner" }))).toBe("none");
  expect(wayOut(organization({ personal: true, role: "member" }))).toBe("none");
});

test("nothing is offered where the server didn't say what the organization is to the person", () => {
  // An OpenBot that keeps one organization has no list of them: the phone knows only its id.
  expect(wayOut({ id: "default", active: true })).toBe("none");
  expect(wayOut(organization({ role: undefined }))).toBe("none");
  expect(wayOut(organization({ personal: undefined }))).toBe("none");
});

test("after one is deleted or left, the list is read again and a pick that is gone is not used", async () => {
  let listed: ListedOrganization[] = [
    { id: "org_own", active: true },
    { id: "org_work" },
  ];
  let reads = 0;
  const kept = new Map<string, string>([["person_1", "org_work"]]);
  const choice = createOrganizationChoice(
    async () => {
      reads += 1;
      return listed;
    },
    {
      read: async (person) => kept.get(person) ?? null,
      write: async (person, id) => {
        kept.set(person, id);
      },
    },
    () => "person_1",
  );
  expect(await choice.current("token")).toBe("org_work");
  // Asked again, it is what is known: one read for the sign-in.
  expect(await choice.current("token")).toBe("org_work");
  expect(reads).toBe(1);

  listed = [{ id: "org_own", active: true }];
  const now = await choice.reread("token");
  expect(reads).toBe(2);
  expect(now.organizations.map((one) => one.id)).toEqual(["org_own"]);
  expect(now.currentId).toBe("org_own");
  expect(await choice.current("token")).toBe("org_own");
});

test("Account's rows swipe for the way out, and both ways read the person's organizations again", () => {
  // The screens need a phone, so their source is read.
  const account = source("app", "(tabs)", "(account)", "account.tsx");
  expect(account).toContain("action={swipe(organization)}");
  expect(account).toContain("wayOut(organization)");
  expect(account).toContain("await rereadOrganizations();");
  expect(source("app", "delete-organization.tsx")).toContain(
    "await rereadOrganizations()",
  );
  // A swipe alone does nothing: what it offers can't be taken back, so only a tap on the button does it.
  const row = source("src", "components", "swipe-row.tsx");
  expect(row).toContain("overshootRight={false}");
  expect(row).not.toContain("onSwipeableOpen=");
});

test("an empty list says so in the middle of the screen", () => {
  // The page and the list are as tall as what the person sees, and the empty state takes the room left in them.
  const screen = source("src", "components", "screen.tsx");
  expect(screen).toContain(
    "contentContainerStyle={{ minHeight: seen?.height }}",
  );
  expect(screen).toContain("{ minHeight: room?.height },");
  expect(source("src", "components", "empty-state.tsx")).toContain(
    'className="grow items-center justify-center',
  );
  for (const list of [
    ["app", "(tabs)", "(bots)", "bots.tsx"],
    ["app", "(tabs)", "(conversations)", "index.tsx"],
  ])
    expect(source(...list)).toContain("<ScreenList");
});

test("the fade under the header shows only over what has scrolled under it", () => {
  const screen = source("src", "components", "screen.tsx");
  // A page says where it is scrolled to, and one that is at rest has no fade over its own first lines.
  expect(screen).toContain("scrolledTo(event.nativeEvent.contentOffset.y)");
  expect(screen).toContain("<TopFade under={under ?? false} />");
  expect(screen).toContain("under === false ? 0 : 1");
});
