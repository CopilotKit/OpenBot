import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  inSettings,
  SETTINGS_ELSEWHERE,
  sectionOf,
  settingsElsewhere,
} from "@/components/settings-frame/places";

/**
 * A PAGE OF SETTINGS OUTSIDE /settings IS DRAWN IN SETTINGS' FRAME. A route says which Settings entry
 * it sits under in its static data (`staticData.settings`, page-arrival.tsx); the frame decides by
 * the page's address (places.ts `SETTINGS_ELSEWHERE`). Found on staging: the field was declared on
 * Memory, Skills and the connector pages, and nothing read it, so Your invitations and Connectors
 * were drawn in the chat's frame. This holds the two to each other, over the app's real route files:
 * a route that says it is Settings' is drawn there, with its entry lit, and nothing is listed that no
 * route says.
 */
const ROUTES = join(import.meta.dir, "..", "src", "routes", "_authed", "_app");

/** A route file's address, as TanStack's file routes read its name; each `$param` as one word. */
function addressOf(file: string): string {
  const segments = file
    .replace(/\.tsx$/, "")
    .split(".")
    .filter((segment) => segment !== "index")
    .map((segment) => segment.replace(/_$/, ""))
    .map((segment) => (segment.startsWith("$") ? "x" : segment));
  return `/${segments.join("/")}`;
}

const marked = readdirSync(ROUTES)
  .filter((file) => file.endsWith(".tsx") && !file.startsWith("-"))
  .flatMap((file) => {
    const said = readFileSync(join(ROUTES, file), "utf8").match(
      /staticData:\s*\{[^}]*\bsettings:\s*"([a-z-]+)"/,
    )?.[1];
    return said ? [{ file, address: addressOf(file), section: said }] : [];
  });

describe("Settings' pages at other addresses", () => {
  test("the app has some, invitations among them", () => {
    expect(marked.map(({ address }) => address)).toContain("/invitations");
    expect(marked.map(({ address }) => address)).toContain("/invitations/x");
  });

  test("every route that says it is Settings' is drawn in Settings' frame, with its entry lit", () => {
    const wrong = marked.filter(
      ({ address, section }) =>
        !inSettings(address) ||
        settingsElsewhere(address) !== section ||
        sectionOf(address, () => false)?.id !== section,
    );
    expect(wrong).toEqual([]);
  });

  test("every address listed is one a route says is Settings'", () => {
    const unsaid = SETTINGS_ELSEWHERE.filter(
      ({ under, section }) =>
        !marked.some(
          (route) => route.address === under && route.section === section,
        ),
    );
    expect(unsaid).toEqual([]);
  });

  test("the chat's own pages stay out of it", () => {
    expect(
      [
        "/",
        "/inbox",
        "/bots/x",
        "/channel/x",
        "/routines",
        "/invitationsx",
      ].filter(inSettings),
    ).toEqual([]);
  });
});
