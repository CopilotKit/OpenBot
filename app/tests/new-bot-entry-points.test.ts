import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

setDefaultTimeout(15_000);

/**
 * NEW BOT OPENS OVER THE VIEW THE PERSON IS ON, FROM EVERY PLACE THE NEW DESIGN DRAWS IT.
 *
 * The new design's rail and the phone's Bots list each linked to `/bots?new`: pressing New Bot left
 * the conversation the person was in for the old Bots page, and Close left them there, with focus
 * nowhere near where they started. The design opens New Bot over the current view and moves only
 * once a Bot is made. Each new entry point was written as a fresh link, copied from the old pages,
 * so the fix is one opener (`openBotMaker`, or `NewBotButton` on a screen both designs draw) and this
 * guard, which fails on any file under app/src that links to `/bots` with `new: true` and isn't one
 * of today's pages listed below with why.
 */

const SRC = join(import.meta.dir, "..", "src");

/** Today's pages and addresses, never drawn by the new design's own surfaces. */
const TODAY_ONLY: Record<string, string> = {
  "components/bots/new-bot-button.tsx":
    "the opener itself: its link is what it draws without the new design",
  "components/bots/bot-roster.tsx":
    "today's Bots page, reached in the new design only by its old address",
  "components/app-sidebar/bots-panel.tsx": "today's sidebar",
  "skins/opendots/sidebar.tsx": "a skin of today's design",
  "skins/openfuse/bots-sheet.tsx": "a skin of today's design",
  "routes/_authed/_app/bots.index.tsx":
    "the Bots page's own New Bot, on the page its ?new opens over",
  "lib/agents/legacy-routes.ts":
    "an old address (/agents/new) kept working, to the page that serves it",
};

/** A link to exactly `/bots` carrying `new: true`, in JSX or in a navigate/link object. */
function linksToNewBot(text: string): boolean {
  if (!/new:\s*true/.test(text)) return false;
  return /to(=|:\s*)"\/bots"/.test(text);
}

test("no place the new design draws links to /bots?new: each opens New Bot over the view", () => {
  const offenders: string[] = [];
  for (const file of new Bun.Glob("**/*.{ts,tsx}").scanSync({ cwd: SRC })) {
    if (file.startsWith("lib/api/generated/")) continue;
    const text = readFileSync(join(SRC, file), "utf8");
    if (linksToNewBot(text) && !(file in TODAY_ONLY)) offenders.push(file);
  }
  expect(offenders).toEqual([]);
});

test("every file listed as today's only still links there, so the list only shrinks", () => {
  const stale = Object.keys(TODAY_ONLY).filter(
    (file) => !linksToNewBot(readFileSync(join(SRC, file), "utf8")),
  );
  expect(stale).toEqual([]);
});

test("the rail's and the phone list's New Bot are marked for focus to come back to", () => {
  for (const file of [
    "components/redesign-shell/bot-rail/bot-rail.tsx",
    "components/redesign-shell/bot-rail/phone-bot-list.tsx",
  ]) {
    const text = readFileSync(join(SRC, file), "utf8");
    expect(text).toContain("data-new-bot");
    expect(text).toContain("openBotMaker");
  }
});
