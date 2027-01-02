import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * A PHONE TEST THE ROOT RUNS NEVER LOADS A PACKAGE ONLY THE PHONE INSTALLS.
 *
 * The root's `bun test` runs mobile/tests without the phone's own install (no `npm ci` in mobile/), so a package that
 * only mobile/package.json lists is not there. Tests that need one are `.check.ts` under with-packages/, which CI runs
 * after the phone's install (./with-packages/run.ts). FOUND IN 1.5 (2 January 2027): the dock's words module started
 * importing the phone's markdown-to-plain-words helper, which loads remark-gfm, remark-parse and unified, phone-only
 * packages; every root-run test that reached the dock's words (dock-order.test.ts among them) failed in CI with "Cannot
 * find package 'remark-gfm'", and passed on a laptop, where the phone's install is there.
 *
 * So this follows every import a root-run test loads (type-only imports load nothing), through the phone's own files,
 * and fails on any package that mobile/package.json lists and the root's package.json doesn't. It reads the files, not
 * the install, so a laptop with the phone's packages installed sees what CI sees.
 */
const MOBILE = resolve(import.meta.dir, "..");
const ROOT = resolve(MOBILE, "..");

const deps = (file: string): Set<string> => {
  const pkg = JSON.parse(readFileSync(file, "utf8")) as Record<
    string,
    Record<string, string> | undefined
  >;
  return new Set(
    ["dependencies", "devDependencies", "optionalDependencies"].flatMap(
      (field) => Object.keys(pkg[field] ?? {}),
    ),
  );
};
const phone = deps(join(MOBILE, "package.json"));
const root = deps(join(ROOT, "package.json"));
const phoneOnly = (name: string) => phone.has(name) && !root.has(name);

/**
 * Whether the root's install gives `name` to `file`: a package resolves from the importing file's own package up, so
 * a web app file the phone's tests share (app/src) has the web app's packages as well as the root's.
 */
function installedFor(file: string, name: string): boolean {
  if (root.has(name)) return true;
  for (
    let dir = dirname(file);
    dir.startsWith(ROOT) && dir !== ROOT;
    dir = dirname(dir)
  ) {
    if (dir === MOBILE) return false;
    const own = join(dir, "package.json");
    if (existsSync(own)) return deps(own).has(name);
  }
  return false;
}

/** A package's name from a bare specifier: `@scope/name/sub` is `@scope/name`, `name/sub` is `name`. */
const packageOf = (specifier: string) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

/** What a file loads when it runs: static and dynamic imports and re-exports, not `import type`. */
function loads(text: string): string[] {
  const code = text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  const found: string[] = [];
  const statements =
    /(?:^|[;\n])\s*(import|export)\s+(type\s+)?(?:[^'"`;]*?\sfrom\s+)?["']([^"']+)["']/g;
  for (const match of code.matchAll(statements))
    if (!match[2]) found.push(match[3] as string);
  for (const match of code.matchAll(
    /\b(?:import|require)\(\s*["']([^"']+)["']\s*\)/g,
  ))
    found.push(match[1] as string);
  return found;
}

const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json"];

function fileOf(from: string, specifier: string): string | undefined {
  const base = resolve(dirname(from), specifier);
  for (const candidate of [
    base,
    ...EXTENSIONS.map((ext) => base + ext),
    ...EXTENSIONS.map((ext) => join(base, `index${ext}`)),
  ])
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  return undefined;
}

/**
 * What the root-run tests stand in for with `mock.module`: a package, which then never loads, or a file of the phone's,
 * whose own imports then never load. Bun runs the root's test files in one process, where a stand-in holds for every
 * file after it, as the phone's tests rely on.
 */
function standIns(tests: string[]): {
  packages: Set<string>;
  files: Set<string>;
} {
  const packages = new Set<string>();
  const files = new Set<string>();
  for (const test of tests)
    for (const match of readFileSync(test, "utf8").matchAll(
      /mock\.module\(\s*["']([^"']+)["']/g,
    )) {
      const specifier = match[1] as string;
      if (!specifier.startsWith(".")) packages.add(packageOf(specifier));
      else {
        const file = fileOf(test, specifier);
        if (file) files.add(file);
      }
    }
  return { packages, files };
}

/** Each phone-only package a root-run test reaches, with the chain of files that reaches it. */
function phoneOnlyReached(
  entry: string,
  stoodIn: { packages: Set<string>; files: Set<string> },
): string[] {
  const seen = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  const hits: string[] = [];
  while (queue.length) {
    const file = queue.shift() as string;
    for (const specifier of loads(readFileSync(file, "utf8"))) {
      if (specifier.startsWith(".")) {
        const next = fileOf(file, specifier);
        if (next && !seen.has(next) && !stoodIn.files.has(next)) {
          seen.set(next, file);
          queue.push(next);
        }
        continue;
      }
      const name = packageOf(specifier);
      if (!phone.has(name) || stoodIn.packages.has(name)) continue;
      if (installedFor(file, name)) continue;
      const chain = [name];
      for (let at: string | null | undefined = file; at; at = seen.get(at))
        chain.unshift(at.replace(`${ROOT}/`, ""));
      hits.push(chain.join(" -> "));
    }
  }
  return hits;
}

/** The test files the root's `bun test` runs under mobile/tests: every `.test.ts(x)` outside with-packages/. */
function rootRun(dir = import.meta.dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === "with-packages" || entry.name === "node_modules"
        ? []
        : rootRun(path);
    return /\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

test("a phone test the root runs loads no package only the phone installs", () => {
  const tests = rootRun();
  const stoodIn = standIns(tests);
  const reached = tests.flatMap((test) => phoneOnlyReached(test, stoodIn));
  expect([...new Set(reached)].sort()).toEqual([]);
});

test("the rule sees a phone-only package, through a file, and not a type-only import", () => {
  expect(phoneOnly("react-native")).toBe(true);
  expect(phoneOnly("remark-gfm")).toBe(true);
  // The web app's files have the web app's packages; the phone's have only the root's.
  expect(installedFor(join(ROOT, "app/src/lib/utils.ts"), "react")).toBe(true);
  expect(
    installedFor(join(MOBILE, "src/plain-markdown.ts"), "remark-gfm"),
  ).toBe(false);
  expect(
    loads(
      'import { x } from "./a";\nimport type { Y } from "b";\nexport { z } from "c";',
    ),
  ).toEqual(["./a", "c"]);
  expect(loads('const m = await import("d");')).toEqual(["d"]);
  expect(packageOf("@scope/name/sub")).toBe("@scope/name");
});
