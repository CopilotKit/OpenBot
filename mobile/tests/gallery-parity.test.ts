/**
 * The cards a Bot draws read on the phone as the web app's (../src/gallery/ against app/src/components/gallery/): the
 * phone announces each card it draws under the web app's name, title and kind, asks the same decisions, keys a list
 * still arriving by position as the web does, and opens a figure's link where the web app's card links it.
 */
import { expect, test } from "bun:test";
import { GALLERY as ACTIVITY } from "../../app/src/components/gallery/activity";
import { GALLERY as CARDS } from "../../app/src/components/gallery/cards";
import { GALLERY as CHARTS } from "../../app/src/components/gallery/charts";
import { GALLERY as DECISION_CARDS } from "../../app/src/components/gallery/decisions";
import { GALLERY as FORM } from "../../app/src/components/gallery/form";
import { isWebAddress as webIsWebAddress } from "../../app/src/components/gallery/frame";
import { byPosition as webByPosition } from "../../app/src/components/gallery/positions";
import { GALLERY as QUOTE } from "../../app/src/components/gallery/quote";
import { GALLERY as TABLE } from "../../app/src/components/gallery/table";
import { ANNOUNCED } from "../src/gallery/announced";
import {
  byPosition,
  DECISIONS,
  isWebAddress,
  SHOWN,
} from "../src/gallery/drawn";

const WEB = new Map(
  [
    ...ACTIVITY,
    ...CARDS,
    ...CHARTS,
    ...DECISION_CARDS,
    ...FORM,
    ...QUOTE,
    ...TABLE,
  ].map((component) => [component.name, component]),
);

test("each card the phone announces has the web app's name, title and kind", () => {
  for (const entry of ANNOUNCED) {
    const web = WEB.get(entry.name);
    expect(web).toBeDefined();
    expect({ name: entry.name, title: entry.title, kind: entry.kind }).toEqual({
      name: entry.name,
      title: web?.title ?? "",
      kind: web?.kind as typeof entry.kind,
    });
  }
  // What the phone draws as a card that only shows is what it announces, and nothing else.
  expect(ANNOUNCED.map((entry) => entry.name).sort()).toEqual(
    [...SHOWN].sort(),
  );
});

test("the decisions the phone draws are the web app's, asked under the same names", () => {
  for (const name of DECISIONS) {
    if (name === "openbot_run_paused") continue; // OpenBot's own, not a card a Bot is given.
    expect(WEB.get(name)?.kind).toBe("decision");
  }
});

test("a list still arriving is keyed by position, as the web keys it", () => {
  for (const items of [
    [],
    ["Re"],
    ["Revenue", "Q", "Q"],
    [{ label: "EMEA", value: 12 }, { label: "EMEA" }],
  ])
    expect(byPosition(items)).toEqual(webByPosition(items));
});

/** Links a Bot puts on a figure or a source, as it writes them. */
const SAME_LINK: unknown[] = [
  "https://example.com/reports/q3-pipeline",
  "http://intranet.example.com/dash?team=sales#q3",
  "HTTPS://EXAMPLE.COM/Report",
  "mailto:finance@example.com",
  "javascript:alert(1)",
  "ftp://files.example.com/q3.csv",
  "/reports/q3",
  "example.com/q3",
  "",
  42,
  null,
  undefined,
  { url: "https://example.com" },
];

test("a figure opens a link where the web app's card links it", () => {
  for (const href of SAME_LINK)
    expect(isWebAddress(href)).toBe(webIsWebAddress(href));
});

for (const href of [" https://example.com/reports/q3", "https://"]) {
  // Known difference: the web is the reference; see the phonecopies report.
  test.failing(`a figure with the link ${JSON.stringify(href)} opens where the web app's does`, () => {
    expect(isWebAddress(href)).toBe(webIsWebAddress(href));
  });
}
