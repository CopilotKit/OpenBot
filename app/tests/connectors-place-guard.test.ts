import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NAMES_CONNECTORS_PLACE } from "@openbot/shared/connectors-page";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Guard: no text in the apps says Connectors is "in the sidebar".
 *
 * FOUND ON THE STAGING WALK: New Bot's Connectors & computer, with no accounts yet, said "Add
 * accounts in Connectors in the sidebar", and in the new design Connectors is in Settings. About
 * twenty texts across the app named the page by where it sat in today's design, each written on
 * its own, so a redesign that moved the page left every one of them wrong. Every text now names the
 * page and links it where it can (`ConnectorsPageLink`, components/connections), or says
 * `CONNECTORS_PAGE` where it can't (shared/connectors-page.ts), which is true in both designs.
 *
 * Read: every .ts and .tsx under app/src, desktop/src, mobile/src and shared, but tests and the
 * file that holds the rule. Comments count: they are where the next text is copied from.
 */
const REPO = join(import.meta.dir, "..", "..");
const ROOTS = ["app/src", "desktop/src", "mobile/src", "shared"];
const SKIPPED = new Set(["node_modules", "generated", "dist", "tests"]);
const IS_TEST = /\.(test|spec|probe|fixture)\.tsx?$/;
const THE_RULE = "shared/connectors-page.ts";

function* sourceFiles(path: string): Generator<string> {
  const full = join(REPO, path);
  if (!statSync(full, { throwIfNoEntry: false })) return;
  for (const name of readdirSync(full)) {
    if (SKIPPED.has(name)) continue;
    const child = join(path, name);
    if (statSync(join(REPO, child)).isDirectory()) yield* sourceFiles(child);
    else if (/\.tsx?$/.test(name) && !IS_TEST.test(name)) yield child;
  }
}

/** Each place a text names Connectors (or Apps, Connections) as being in the sidebar. */
export function namesItsPlace(source: string): string[] {
  return Array.from(
    source.matchAll(new RegExp(NAMES_CONNECTORS_PLACE.source, "gi")),
    (match) => match[0].replace(/\s+/g, " "),
  );
}

test("finds a text that names where Connectors sits, and passes one that names the page", () => {
  expect(
    namesItsPlace(`"Add accounts in Connectors in the sidebar."`),
  ).toHaveLength(1);
  // Split over two lines of JSX, as Prettier leaves a long sentence.
  expect(
    namesItsPlace(
      `Connect an account under <Link to="/connections">Connectors</Link>{" "}\n in the sidebar.`,
    ),
  ).toHaveLength(1);
  expect(namesItsPlace(`"Open it from Apps in the sidebar."`)).toHaveLength(1);
  expect(namesItsPlace(`"Add accounts on the Connectors page."`)).toEqual([]);
  expect(namesItsPlace(`"Add accounts in Settings under Connectors."`)).toEqual(
    [],
  );
  // The sidebar named for something else.
  expect(
    namesItsPlace(`"Choose which line stands out in the sidebar."`),
  ).toEqual([]);
});

test("no text in the apps names where Connectors sits", () => {
  const found: string[] = [];
  for (const root of ROOTS)
    for (const file of sourceFiles(root)) {
      if (file === THE_RULE) continue;
      for (const said of namesItsPlace(readFileSync(join(REPO, file), "utf8")))
        found.push(`${file}: ${said}`);
    }
  expect(found).toEqual([]);
});
