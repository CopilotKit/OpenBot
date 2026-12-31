/**
 * The Bots tab in the new design draws where the design draws. Measured from the design's own phone captures at 390
 * points wide (ios/iosBots, ios/iosGroupSaved), and held for every row in every state: the grip's place is kept where
 * no grip shows, so every orb lines up; the rows sit inside the design's page inset; and the gallery's sample is the
 * screen's own list, so what the gallery shows is what a person sees.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  GUTTER,
  HIT,
  LIST_TOP,
  ORB,
  RULE_INSET,
} from "../src/personal-order/row-geometry";

const mobile = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(mobile, path), "utf8");

/** Points across the design's 390-wide phone, read off its captures. */
const DESIGN = {
  gripCentre: 29,
  orbLeft: 51,
  chatCentre: 361,
  ruleLeft: 17,
  width: 390,
};
const near = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2);

test("a Bot row's grip, orb, Subthreads button and the rule after a group sit where the design draws them", () => {
  near(GUTTER + HIT / 2, DESIGN.gripCentre);
  near(GUTTER + HIT, DESIGN.orbLeft);
  near(DESIGN.width - GUTTER - HIT / 2, DESIGN.chatCentre);
  near(GUTTER + RULE_INSET, DESIGN.ruleLeft);
  expect(ORB).toBe(34);
  expect(LIST_TOP).toBe(4);
});

test("every row keeps the grip's place, so an orb lines up whether or not its grip shows", () => {
  const row = read("src/personal-order/bot-row.tsx");
  // The only place a row starts: its grip, or a space exactly the grip's width.
  const lead = row.match(/\{grip \?\? (<View[^}]*\}\} \/>)\}/);
  expect(lead?.[1]).toBe("<View style={{ width: HIT }} />");
  // The list lays its rows inside the design's page inset.
  const list = read("src/personal-order/bots-list.tsx");
  expect(list).toContain("marginHorizontal: GUTTER");
});

test("the gallery's Bots tab is the screen's own list, not rows put together by hand", () => {
  const gallery = read("app/gallery.tsx");
  expect(gallery).not.toMatch(/<BotRow\b|<GroupHeading\b/);
  const sample = read("src/personal-order/bots-gallery.tsx");
  expect(sample).toContain("<BotsList");
  expect(sample).toContain("orderRows(");
  expect(sample).not.toMatch(/<BotRow\b|<GroupHeading\b/);
});
