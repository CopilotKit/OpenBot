import { describe, expect, test } from "bun:test";
import {
  ADMIN_SECTIONS,
  withBotAdministration,
} from "@/components/admin/admin-sections";

const to = (linkOptions: unknown) => (linkOptions as { to?: string }).to;

describe("Admin's groups", () => {
  test("follow the eight, then Vault, then the organization", () => {
    expect(ADMIN_SECTIONS.map((section) => section.title)).toEqual([
      "Routines",
      "Skills",
      "Connectors",
      "Computer",
      "Approvals",
      "Activity",
      "Vault",
      "Organization",
    ]);
  });

  test("keep People and Teams together, under the organization", () => {
    const organization = ADMIN_SECTIONS.find(
      (section) => section.title === "Organization",
    );
    expect(organization?.items.map((entry) => entry.title)).toEqual([
      "People",
      "Teams",
      "Permissions",
      "Artifacts",
      "UI components",
      "Enterprise history",
      "Identity providers",
      "AI providers",
    ]);
    // No group calls everybody a team: a team is one named group inside the organization.
    expect(ADMIN_SECTIONS.map((section) => section.title)).not.toContain(
      "Team",
    );
  });

  test("hold UI components under the organization, and leave the page it is written on to it", () => {
    const groups = ADMIN_SECTIONS.filter((section) =>
      section.items.some(
        (entry) => to(entry.linkOptions) === "/admin/components",
      ),
    ).map((section) => section.title);
    expect(groups).toEqual(["Organization"]);
  });

  test("rename Plugins, Audit, Credentials and Check-ins, and keep their addresses", () => {
    const entries = ADMIN_SECTIONS.flatMap((section) => section.items);
    const titled = (title: string) =>
      to(entries.find((entry) => entry.title === title)?.linkOptions);

    expect(titled("Connectors")).toBe("/admin/plugins");
    expect(titled("Activity")).toBe("/admin/audit");
    expect(titled("Vault")).toBe("/admin/credentials");
    expect(titled("Proactivity")).toBe("/admin/proactive");
    const titles = entries.map((entry) => entry.title);
    for (const retired of ["Plugins", "Audit", "Credentials", "Check-ins"])
      expect(titles).not.toContain(retired);
  });

  test("name the page under Routines for what it sets: Proactivity, at the address it always had", () => {
    // Regression (dogfooding, Dec 8): the entry and the page read "Routines" and held only the
    // proactivity switch, its daily limit and how it went. Routines are each person's own.
    const routines = ADMIN_SECTIONS.find(
      (section) => section.title === "Routines",
    );
    expect(
      routines?.items.map((entry) => [entry.title, to(entry.linkOptions)]),
    ).toEqual([["Proactivity", "/admin/proactive"]]);
  });

  test("keep Teams inside Admin, where the same pages everybody opens at /teams are drawn", () => {
    const teams = ADMIN_SECTIONS.flatMap((section) => section.items).find(
      (entry) => entry.title === "Teams",
    );
    expect(to(teams?.linkOptions)).toBe("/admin/teams");
  });

  test("list every Admin page once", () => {
    const addresses = ADMIN_SECTIONS.flatMap((section) =>
      section.items.map((entry) => to(entry.linkOptions)),
    );
    expect(new Set(addresses).size).toBe(addresses.length);
    expect(addresses.sort()).toEqual(
      [
        "/admin/approvals",
        "/admin/artifacts",
        "/admin/audit",
        "/admin/boundaries",
        "/admin/components",
        "/admin/computers",
        "/admin/credentials",
        "/admin/history-sync",
        "/admin/identity-providers",
        "/admin/learning",
        "/admin/people",
        "/admin/permissions",
        "/admin/plugins",
        "/admin/proactive",
        "/admin/providers",
        "/admin/skills",
        "/admin/teams",
        "/admin/what-if",
      ].sort(),
    );
  });

  test("put Bots first, as a group of its own, where Bot admin is offered", () => {
    // Asked for in dogfooding (Atai, Dec 28): Bots sat under Organization, near the bottom.
    const offered = withBotAdministration(ADMIN_SECTIONS, true);
    expect(offered[0]?.title).toBe("Bots");
    expect(offered[0]?.items.map((entry) => to(entry.linkOptions))).toEqual([
      "/bot-admin",
    ]);
    const holding = offered
      .filter((section) =>
        section.items.some((entry) => to(entry.linkOptions) === "/bot-admin"),
      )
      .map((section) => section.title);
    expect(holding).toEqual(["Bots"]);
    expect(offered.slice(1)).toEqual([...ADMIN_SECTIONS]);
  });

  test("leave the menu as it is where Bot admin isn't offered", () => {
    expect(withBotAdministration(ADMIN_SECTIONS, false)).toEqual(
      ADMIN_SECTIONS,
    );
  });
});
