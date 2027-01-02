/**
 * Whose subthreads the Subthreads tab shows, chosen from its title in the new design (src/subthreads/scope.ts): a Bot
 * that goes away (deleted, hidden, no longer shared) leaves the list at All Bots rather than empty under a name that's
 * gone. The chooser's Bots and their order are every picker's (src/use-pickable-bots.ts, tests/home.test.ts).
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";
import { scopeTitle, shownScope } from "../src/subthreads/scope";

// It reads a directory tree: 5x its slowest test, at least 15 s, not bun's default 5 s (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const BOTS = [
  { id: "sales", name: "Sales" },
  { id: "growth", name: "Growth Analyst" },
  { id: "legal", name: "Legal" },
];

test("a Bot chosen stays shown while the person sees it, and gone, the list shows All Bots", () => {
  expect(shownScope("sales", BOTS)).toBe("sales");
  expect(shownScope(null, BOTS)).toBeNull();
  // Hidden since it was chosen, or deleted: All Bots.
  expect(shownScope("old", BOTS)).toBeNull();
  // Before the Bots are read, the choice stands, so the list doesn't flash every Bot's subthreads.
  expect(shownScope("sales", undefined)).toBe("sales");
});

test("the title names the Bot shown, or All Bots", () => {
  expect(scopeTitle(null, BOTS)).toBe("All Bots");
  expect(scopeTitle("growth", BOTS)).toBe("Growth Analyst");
});

test("one Bot's subthreads are the Subthreads tab showing that Bot: nothing opens a separate list of them", async () => {
  const mobile = join(import.meta.dir, "..");
  const opensOldList = /pathname:\s*"\/bot-subthreads"|"\/bot-subthreads\?/;
  const files = [...new Glob("{app,src}/**/*.{ts,tsx}").scanSync(mobile)];
  const offenders: string[] = [];
  for (const file of files)
    if (opensOldList.test(await Bun.file(join(mobile, file)).text()))
      offenders.push(file);
  expect(offenders).toEqual([]);
  // The Bots tab's Subthreads button sets the tab's chooser and opens the tab, the same way the old address does.
  const botsTab = await Bun.file(
    join(mobile, "src/personal-order/bots-screen.tsx"),
  ).text();
  expect(botsTab).toContain("openBotSubthreads(");
});
