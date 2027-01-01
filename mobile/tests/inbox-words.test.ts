/**
 * In OpenBot 1.5 the Chief of Staff became the Inbox, and the Inbox has words of its own: For review, In progress,
 * Done today, and "Needs your input" for a row that waits on the person. What the Chief of Staff did across Bots is
 * Checks across Bots, under Settings → Notifications. API fields, enum values, routes and tool names keep their names;
 * only what a person reads changed.
 *
 * MISSED BEFORE: the new design came to the phone screen by screen, and each screen kept the words it was written
 * with, so "Needs you", "Being handled" and "your Chief of Staff" stayed on screens the new design draws. Nothing read
 * the phone's words as a whole. This test does: no string a person reads in the phone's own code says them.
 *
 * The old design keeps its own names while its switch exists, so every name only the old design says is in one file
 * (src/old-design-words.ts), picked through src/checks-words.ts with the switch off, and leaves with the switch.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { checksWords, NEW_CHECKS_WORDS } from "../src/checks-words";
import { OLD_CHECKS_WORDS } from "../src/old-design-words";
import { CHIEF_OF_STAFF_WHAT_IT_IS } from "../src/shared-copy/tool-name";

// It reads a directory tree: 5x its slowest test, at least 15 s, not bun's default 5 s (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const MOBILE = join(import.meta.dir, "..");

/** What the new design no longer says, anywhere a person reads it on the phone. */
const RETIRED: readonly { said: string; pattern: RegExp }[] = [
  { said: "Chief of Staff", pattern: /chief of staff/i },
  // "needs you", "need you" and "Needs you · 3"; "needs your input" is the new design's own.
  { said: "Needs you", pattern: /\bneeds? you\b/i },
  { said: "Being handled", pattern: /\bbeing handled\b/i },
];

/**
 * Left out, each with why. Nothing else is: a new file is read as the new design's.
 */
const EXEMPT: readonly string[] = [
  // The old design's own names, picked only while the switch is off (src/checks-words.ts); deleted with the switch.
  "src/old-design-words.ts",
  // Generated from shared/ by `bun run mobile:shared`, never edited here: the words change in shared/ (the web
  // app's words), and the phone takes them on its next build of the copy.
  "src/shared-copy",
  // Generated from the API description; its comments are the spec's.
  "src/api/generated",
];

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (EXEMPT.includes(relative(MOBILE, path))) return [];
    if (statSync(path).isDirectory()) return filesUnder(path);
    return /\.(ts|tsx|js)$/.test(name) ? [path] : [];
  });
}

/**
 * The design's own sentences that use one of those words in plain speech, not as a list's name. Each is the
 * prototype's, word for word, and the web app says the same.
 */
const DESIGN_SAYS: readonly string[] = [
  // The Proactivity row under Notifications (prototype.html:16309).
  "Let your Bots look for work that needs you.",
];

/** The code as a person could read it: no comments, words split over lines joined again, the design's own sentences out. */
function readable(source: string): string {
  let text = source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:\\"'`])\/\/[^\n]*/g, "$1")
    .replace(/\s+/g, " ");
  for (const sentence of DESIGN_SAYS) text = text.replaceAll(sentence, " ");
  return text;
}

test("no screen of the phone says Needs you, Being handled or Chief of Staff", () => {
  const files = [
    ...filesUnder(join(MOBILE, "app")),
    ...filesUnder(join(MOBILE, "src")),
  ];
  expect(files.length).toBeGreaterThan(100);
  const found: string[] = [];
  for (const file of files) {
    const text = readable(readFileSync(file, "utf8"));
    for (const { said, pattern } of RETIRED)
      if (pattern.test(text)) found.push(`${relative(MOBILE, file)}: ${said}`);
  }
  expect(found).toEqual([]);
});

test("the switch picks the words: the new design's say none of the old, and off is today's app, word for word", () => {
  expect(checksWords(true)).toBe(NEW_CHECKS_WORDS);
  expect(checksWords(false)).toBe(OLD_CHECKS_WORDS);
  for (const said of Object.values(NEW_CHECKS_WORDS))
    for (const { pattern } of RETIRED) expect(said).not.toMatch(pattern);
  // What the old design said before the new words came, kept exactly while its switch exists.
  expect(OLD_CHECKS_WORDS).toEqual({
    title: "Chief of Staff",
    whatItIs: CHIEF_OF_STAFF_WHAT_IT_IS,
    whatItDoes:
      "On its schedule it has the Bots it covers look, drops what doesn't need you, and raises the rest in one place. The Bots that report to it look on its schedule, not their own. A Bot that reaches you directly keeps its own schedule and still tells you itself. It never acts for you: anything it suggests asks you first.",
    setUp: "Set up a Chief of Staff",
    // The web app's old words, from shared/old-design-words.ts: one source for both apps.
    reportsTo: "Reports to your Chief of Staff",
    onSchedule: "On your Chief of Staff's schedule",
    onScheduleInLine: "on your Chief of Staff's schedule",
    looksOnSchedule:
      "Looks on your Chief of Staff's schedule and tells you when something needs you.",
    closedBy: "Your Chief of Staff",
    adminOff: "Your Chief of Staff can't run until they turn it back on.",
    personOff:
      "Turn it back on in Notifications for your Chief of Staff to run.",
    readsFrom:
      "Connect an account under Connectors in Account so your Chief of Staff can read from it.",
    decides:
      "How your Chief of Staff decides what needs you, and how it tells you. Every save is kept as a version.",
    instructionsRow: "How it decides what needs you",
  });
});
