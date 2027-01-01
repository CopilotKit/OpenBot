import { describe, expect, test } from "bun:test";
import {
  sectionOf,
  settingsOwnParent,
  settingsParent,
} from "../src/components/settings-frame/places";

/*
 * WHERE A SETTINGS PAGE SITS: the section lit for it and where its Back goes, as the design has
 * them. The design's prototype keeps a table of each page's parent and lights the section its
 * parents lead up to (`activeSection`). Invoices and Cancel plan, opened from Billing, lit
 * Organization and went back to it, because their addresses start with the organization's
 * (/settings/organization/...). The route-list browser test
 * (fresh-load-every-settings-page-browser) holds every page to this; this holds the rule itself.
 */
const exists = () => true;

describe("a Settings page sits where the design puts it", () => {
  for (const address of [
    "/settings/billing/estimate",
    "/settings/organization/invoices",
    "/settings/organization/cancel-plan",
  ])
    test(`${address} lights Billing and goes back to it`, () => {
      expect({
        section: sectionOf(address, exists)?.id,
        back: settingsParent(address)?.linkProps.to,
        label: settingsParent(address)?.label,
      }).toEqual({
        section: "billing",
        back: "/settings/billing",
        label: "Billing",
      });
    });

  test("a parent named for the page itself wins over the page's own Back", () => {
    expect(settingsOwnParent("/settings/organization/invoices")?.label).toBe(
      "Billing",
    );
    // Under a group's entry, a page keeps its own Back (it may name a nearer page).
    expect(settingsOwnParent("/admin/boundaries/new")).toBeUndefined();
  });

  test("one Bot's spend limit sits under Monthly spend, in Admin", () => {
    expect({
      section: sectionOf("/admin/spend/bot_1", exists)?.id,
      back: settingsParent("/admin/spend/bot_1")?.label,
    }).toEqual({ section: "admin", back: "Monthly spend" });
  });

  test("the Organization's own pages still light Organization", () => {
    expect(sectionOf("/settings/organization/members/mira", exists)?.id).toBe(
      "organization",
    );
  });
});
