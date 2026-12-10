/**
 * THE CI-OF-CI SET, DERIVED, NEVER HAND-PICKED. Every test file anywhere in the repository (tests/,
 * scripts/, e2e/, server/, the agent folders...) that reads anything CI runs on: a workflow, an
 * action, the budgets, the shared CI config under .github/, or a scripts/ci-* script. It reads one
 * itself, or through a module it imports (a helper that loads the workflows), at any depth.
 *
 * A hand-picked list missed e2e/harness/journeys-action.test.ts, which pins e2e.yml's runners, and
 * main's End to end went red on a CI-only change that had passed the list (10 December 2026).
 *
 *   bun scripts/ci-of-ci.ts          lists the set, one path per line
 *   bun scripts/ci-of-ci.ts run      runs the set, each file from its own package (its bunfig)
 *
 * Run it before any CI-only merge (CONTRIBUTING.md). tests/ci-of-ci.test.ts holds the derivation to a
 * test that reads a workflow only through a helper.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/** What makes a file read CI: a path under .github/, or a CI script. */
const READS_CI =
  /\.github[/\\]|["'`]\.github["'`]|scripts\/ci-[\w-]+|ci-budgets\.json|shared-ci\.json/;
const TEST_FILE = /\.(test|spec)\.(ts|tsx|mts|js|mjs)$/;
const SKIP = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "coverage",
  ".turbo",
]);

/** The submodules' folders: another repository's tests, run by its own CI. */
function submodules(root: string): Set<string> {
  const file = join(root, ".gitmodules");
  if (!existsSync(file)) return new Set();
  return new Set(
    [...readFileSync(file, "utf8").matchAll(/^\s*path\s*=\s*(.+)$/gm)].map(
      (m) => (m[1] as string).trim(),
    ),
  );
}

function walk(root: string, at: string, skip: Set<string>, out: string[]) {
  for (const name of readdirSync(at)) {
    if (SKIP.has(name)) continue;
    const path = join(at, name);
    if (skip.has(relative(root, path))) continue;
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isDirectory()) walk(root, path, skip, out);
    else if (TEST_FILE.test(name)) out.push(path);
  }
}

const IMPORT =
  /(?:import|export)\s[^'"]*?from\s*["'](\.{1,2}\/[^"']+)["']|import\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)|require\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;

function resolveImport(from: string, spec: string): string | undefined {
  const base = resolve(dirname(from), spec);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.js`,
    join(base, "index.ts"),
  ])
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  return undefined;
}

/** A file's code without its comments: a comment that names a workflow reads nothing. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
}

/** Whether a file reads CI itself or through what it imports, at any depth. */
function readsCi(file: string, seen = new Map<string, boolean>()): boolean {
  const known = seen.get(file);
  if (known !== undefined) return known;
  seen.set(file, false); // a cycle reads nothing more
  const text = code(readFileSync(file, "utf8"));
  let found = READS_CI.test(text);
  if (!found)
    for (const m of text.matchAll(IMPORT)) {
      const target = resolveImport(file, (m[1] ?? m[2] ?? m[3]) as string);
      // Test helpers and scripts, not the product's own source: product code that names .github is
      // not how a test reads CI, and following it would pull in every test of the product.
      if (target && !/[/\\]src[/\\]/.test(target) && readsCi(target, seen)) {
        found = true;
        break;
      }
    }
  seen.set(file, found);
  return found;
}

/** Every test file under `root` that reads CI, as paths relative to it, sorted. */
export function ciOfCi(root: string): string[] {
  const files: string[] = [];
  walk(root, root, submodules(root), files);
  const seen = new Map<string, boolean>();
  return files
    .filter((file) => readsCi(file, seen))
    .map((file) => relative(root, file))
    .sort();
}

/** The nearest folder above a file with a package.json: where its tests run from. */
function packageOf(root: string, file: string): string {
  let at = dirname(join(root, file));
  while (at.startsWith(root) && !existsSync(join(at, "package.json")))
    at = dirname(at);
  return at.startsWith(root) ? at : root;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const set = ciOfCi(root);
  if (process.argv[2] !== "run") {
    process.stdout.write(`${set.join("\n")}\n`);
  } else {
    const groups = new Map<string, string[]>();
    for (const file of set) {
      const pkg = packageOf(root, file);
      groups.set(pkg, [
        ...(groups.get(pkg) ?? []),
        relative(pkg, join(root, file)),
      ]);
    }
    let failed = false;
    for (const [pkg, files] of groups) {
      process.stderr.write(
        `\n== ${relative(root, pkg) || "."}: ${files.length} file(s)\n`,
      );
      const run = Bun.spawnSync(
        ["bun", "test", ...files.map((f) => `./${f}`)],
        {
          cwd: pkg,
          stdout: "inherit",
          stderr: "inherit",
        },
      );
      if (run.exitCode !== 0) failed = true;
    }
    process.exit(failed ? 1 : 0);
  }
}
