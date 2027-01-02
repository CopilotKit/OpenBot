import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NOT_INSTALLED } from "./not-installed";

/**
 * EVERY BROWSER BUILD LEAVES OUT THE SAME PACKAGES, FROM ONE LIST (./not-installed.ts).
 *
 * FOUND IN 1.5 (2 January 2027): the page budget's build wrote no list, and once its fixtures mounted pages through
 * the app's route tree it reached CopilotKit's map card and failed on `maplibre-gl`, which OpenBot never installs,
 * while ninety-odd other builds each wrote the list by hand. `browserBuild` now adds the list to every build. A test
 * that calls `Bun.build` for the browser itself passes `NOT_INSTALLED`, and no test writes a package of the list by
 * hand, so a package added to it reaches every build at once.
 */
const here = import.meta.dir;
const files = readdirSync(here).filter((name) => /\.(ts|tsx)$/.test(name));

test("a test that builds for the browser itself leaves out the shared list", () => {
  const missing = files.filter((name) => {
    const text = readFileSync(join(here, name), "utf8");
    return (
      /Bun\.build\(/.test(text) &&
      /target: "browser"/.test(text) &&
      name !== "browser-bundle.ts" &&
      !text.includes("NOT_INSTALLED")
    );
  });
  expect(missing).toEqual([]);
});

test("no test writes a package of the shared list by hand", () => {
  const byHand = files.filter((name) => {
    if (name === "not-installed.ts") return false;
    const text = readFileSync(join(here, name), "utf8");
    return NOT_INSTALLED.some((pkg) =>
      new RegExp(`external:[^\\]]*"${pkg}"`).test(text),
    );
  });
  expect(byHand).toEqual([]);
});
