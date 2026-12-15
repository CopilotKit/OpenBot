import { expect, test } from "bun:test";
import { BRAND_MARK, brandMark } from "@/components/onboarding/brand-marks";
import { MOST_USED } from "@/lib/onboarding/apps";

/**
 * The ten most used apps draw their vendor's own mark, bundled with the app: the same on every
 * OpenBot, loading nothing from outside, and small.
 */

test("each of the ten has a mark: small, and loading nothing", async () => {
  for (const key of MOST_USED) {
    const file = Bun.file(BRAND_MARK[key]);
    expect(file.size).toBeLessThan(4096);
    const text = (await file.text()).replace(/^<!--[\s\S]*?-->\s*/, "");
    expect(text.startsWith("<svg")).toBe(true);
    expect(text).not.toMatch(/<script|href="http/);
  }
});

test("the same app from the directory, the catalogue, or by its name alone draws one mark", () => {
  expect(brandMark({ key: "composio-gmail" })).toBe(BRAND_MARK.gmail);
  expect(brandMark({ key: "gmail" })).toBe(BRAND_MARK.gmail);
  expect(brandMark({ key: "server-7", title: "Gmail" })).toBe(BRAND_MARK.gmail);
  expect(brandMark({ key: "google-calendar" })).toBe(BRAND_MARK.googlecalendar);
  expect(brandMark({ key: "arcade-microsoft-teams" })).toBe(
    BRAND_MARK.microsoftteams,
  );
});

test("an app outside the ten has none", () => {
  expect(brandMark({ key: "asana", title: "Asana" })).toBeUndefined();
});
