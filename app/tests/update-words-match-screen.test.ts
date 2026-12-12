import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { KIND_LABEL } from "../src/components/settings/update-routing";
import {
  APP_REQUESTS_TITLE,
  UPDATE_KIND_TITLES,
  UPDATE_KIND_WORDS,
} from "../src/lib/bot-lifecycle/update-words";

/**
 * The chat cards that read or change where updates go say what the Notifications screen says.
 *
 * The screen keeps its words written in its own file, because the server's screen guide reads every
 * label it tells a person to look for there (server/tests/screen-guide.test.ts in openbot-backend):
 * moving them into lib/bot-lifecycle/update-words.ts failed that guide in the v4 build's server
 * check. The cards keep their own copy so their bundle doesn't take in the screen. This holds the two
 * the same, both ways, so neither drifts.
 */

const SCREEN = readFileSync(
  join(import.meta.dir, "../src/components/settings/update-routing.tsx"),
  "utf8",
).replace(/\s+/g, " ");

test("every kind of update has the same title and description on the screen and in the cards", () => {
  const cards: Record<string, { title: string; description: string }> =
    UPDATE_KIND_WORDS;
  expect(cards).toEqual(KIND_LABEL);
});

test("every title the cards give is written on the screen, as the screen guide reads it", () => {
  for (const title of Object.values(UPDATE_KIND_TITLES)) {
    expect(SCREEN).toContain(`"${title}"`);
  }
  expect(SCREEN).toContain(`"${APP_REQUESTS_TITLE}"`);
});
