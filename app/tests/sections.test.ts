import { expect, test } from "bun:test";
import {
  sectionForPath,
  sectionHasPanel,
  sectionRoutesFor,
} from "@/lib/sections";

/*
 * The strip lights the section the page belongs to, so the rule from an address to a section is
 * what keeps the strip and the page in step.
 */

import { NAVIGATION } from "@/lib/navigation";

const routes = sectionRoutesFor(NAVIGATION);

test.each([
  ["/", "conversations"],
  ["/channel/abc", "conversations"],
  ["/channel/new", "conversations"],
  ["/bots", "bots"],
  ["/bots/x/activity", "bots"],
  ["/routines/r1", "routines"],
  // What Bots made is a section of its own, on the strip, not a page in the Conversations panel.
  ["/artifacts", "artifacts"],
  ["/artifacts/a1", "artifacts"],
  ["/skills", "plugins"],
  ["/skills/research", "plugins"],
  ["/connections", "plugins"],
  ["/connections/browse/composio", "plugins"],
  ["/reconnect", "plugins"],
  ["/reconnect/gmail", "plugins"],
] as const)("%s belongs to %s", (pathname, section) => {
  expect(sectionForPath(pathname, routes)).toBe(section);
});

test.each(["/botsy", "/teams", "/channelled", "/reconnecting"])(
  "%s belongs to no section",
  (pathname) => {
    expect(sectionForPath(pathname, routes)).toBeNull();
  },
);

test("Conversations and Bots have a panel, and the other sections none", () => {
  expect(sectionHasPanel("conversations")).toBe(true);
  expect(sectionHasPanel("bots")).toBe(true);
  expect(sectionHasPanel("routines")).toBe(false);
  expect(sectionHasPanel("artifacts")).toBe(false);
});
