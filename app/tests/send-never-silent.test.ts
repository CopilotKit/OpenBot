import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// It reads every file under three folders of the app: past bun's 5 s on a loaded machine.
setDefaultTimeout(15_000);

/**
 * NO SEND PATH SWALLOWS ITS FAILURE.
 *
 * Found on staging: a send that first adds a Bot got a 404 on the add, and the message sat back in
 * the box with nothing said. Every step of a send now fails out loud through one place
 * (channel-chat.tsx `sayUnsaid`): the message wasn't sent, with Try again. This holds the code to it:
 * a call that sends a message (`say`, `sendFromMainChat`, `deliver`, `submitDraft`, `onSubmit`, a
 * group message) never ends in a catch that drops what went wrong (`.catch(() => undefined)`,
 * `.catch(() => {})`, `.catch(() => null)`). A catch there hands the failure to `sayUnsaid`, or throws
 * it on to the box, which puts the words back (composer.tsx).
 *
 * The browser half, each step failing in turn, is send-fails-out-loud-browser.test.tsx and
 * message-kept-until-sent-browser.test.tsx.
 */
const ROOT = join(import.meta.dir, "..", "src");
const PLACES = ["components/channels", "components/main-chat", "routes"];

/** The calls that send a person's message. */
const SENDS =
  /\b(?:say|sayRef\s*\.\s*current|sendFromMainChat|deliver|submitDraft|onSubmit|sendGroupMessage|sendBoxAgain|sendUnsentAgain)\s*\(/;
/** A catch that drops what it caught. */
const DROPS = /\.catch\(\s*\(\s*\)\s*=>\s*(?:undefined|null|\{\s*\})\s*\)/g;

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)
      ? [path]
      : [];
  });
}

/** The statement a catch ends: back to the last `;`, or the start of the block it is in. */
function statementBefore(source: string, at: number): string {
  let start = at;
  let depth = 0;
  while (start > 0) {
    const char = source[start - 1];
    if (char === ")" || char === "]") depth += 1;
    else if (char === "(" || char === "[") {
      if (depth === 0) break;
      depth -= 1;
    } else if (depth === 0 && (char === ";" || char === "{" || char === "}"))
      break;
    start -= 1;
  }
  return source.slice(start, at);
}

test("no call that sends a person's message ends in a catch that drops its failure", () => {
  const swallowed: string[] = [];
  for (const place of PLACES)
    for (const file of files(join(ROOT, place))) {
      const source = readFileSync(file, "utf8");
      for (const drop of source.matchAll(DROPS)) {
        const statement = statementBefore(source, drop.index ?? 0);
        if (SENDS.test(statement)) {
          const line = source.slice(0, drop.index).split("\n").length;
          swallowed.push(`${relative(ROOT, file)}:${line}`);
        }
      }
    }
  expect(swallowed).toEqual([]);
});

test("the rule finds a swallowed send, and lets a handled one through", () => {
  const find = (source: string) =>
    [...source.matchAll(DROPS)].filter((drop) =>
      SENDS.test(statementBefore(source, drop.index ?? 0)),
    ).length;
  // What channel-chat.tsx had before: a starter's failed send, dropped.
  expect(find("await sayRef.current(text).catch(() => undefined);")).toBe(1);
  expect(
    find(
      "void sayRef\n  .current(text, files)\n  .catch(() => {});\nconst x = 1;",
    ),
  ).toBe(1);
  // Handed on: said.
  expect(
    find(
      "await sayRef.current(text).catch((error) => sayUnsaid(error, { noBox: { text } }));",
    ),
  ).toBe(0);
  // Cleanup that sends nothing may drop its failure.
  expect(find("await target.detachActiveRun().catch(() => undefined);")).toBe(
    0,
  );
});
