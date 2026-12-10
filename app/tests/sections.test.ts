import { expect, test } from "bun:test";
import { sectionForPath, sectionHasPanel } from "@/lib/sections";

/*
 * The strip lights the section the page belongs to, so the rule from an address to a section is
 * what keeps the strip and the page in step.
 */

const routes = [
  { id: "artifacts", to: "/artifacts" },
  { id: "bots", to: "/bots" },
  { id: "routines", to: "/routines" },
  { id: "connections", to: "/connections" },
] as const;

test.each([
  // Home is a section of its own, opened by the orb, with its own panel.
  ["/", "home"],
  ["/channel/abc", "conversations"],
  ["/channel/new", "conversations"],
  ["/bots", "bots"],
  ["/bots/x/activity", "bots"],
  ["/routines/r1", "routines"],
  // What Bots made is a section of its own, on the strip, not a page in the Conversations panel.
  ["/artifacts", "artifacts"],
  ["/artifacts/a1", "artifacts"],
  // The apps to reconnect after the move are Connections', loaded fresh or reloaded.
  ["/reconnect", "connections"],
  ["/reconnect/gmail", "connections"],
] as const)("%s belongs to %s", (pathname, section) => {
  expect(sectionForPath(pathname, routes)).toBe(section);
});

test.each(["/botsy", "/teams", "/channelled", "/reconnecting"])(
  "%s belongs to no section",
  (pathname) => {
    expect(sectionForPath(pathname, routes)).toBeNull();
  },
);

test("Home, Conversations and Bots have a panel, and the other sections none", () => {
  expect(sectionHasPanel("home")).toBe(true);
  expect(sectionHasPanel("conversations")).toBe(true);
  expect(sectionHasPanel("bots")).toBe(true);
  expect(sectionHasPanel("routines")).toBe(false);
  expect(sectionHasPanel("artifacts")).toBe(false);
});
