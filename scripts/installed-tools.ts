/**
 * THE TOOLS THIS CHECKOUT RUNS ARE THE ONES IT PINS. A checkout whose node_modules predates a bump
 * runs the old tool: `bunx biome` takes node_modules/.bin/biome when there is one, so a Mac that had
 * not run `bun install` since Biome 2.6.10 was pinned linted with 2.5.10, and said clean or failed
 * where CI, installing fresh, did the opposite. Like pnpm's `verifyDepsBeforeRun: error`, this
 * refuses to run a tool whose installed version is not the one package.json asks for, and says to
 * run `bun install`.
 *
 *   bun scripts/installed-tools.ts @biomejs/biome [typescript ...]
 *
 * package.json's scripts that run Biome (`format`, `format:check`, `lint`) call it first, and
 * scripts/ci-of-ci.ts `run` checks the tools it runs with it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

type Manifest = {
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

const read = (path: string): Manifest | undefined =>
  existsSync(path)
    ? (JSON.parse(readFileSync(path, "utf8")) as Manifest)
    : undefined;

/**
 * What package.json asks for, as a range: `2.6.10`, `^6.0.2`, or an alias's
 * (`npm:@typescript/typescript6@^6.0.2` asks for `^6.0.2`).
 */
function wanted(spec: string): string {
  const alias = /^npm:(@?[^@]+)@(.+)$/.exec(spec);
  return alias ? (alias[2] as string) : spec;
}

/**
 * Each named tool whose installed version is not one package.json at `root` asks for, said as what
 * to do. Empty when every one matches.
 */
export function staleTools(root: string, names: string[]): string[] {
  const manifest = read(join(root, "package.json")) ?? {};
  const specs = { ...manifest.dependencies, ...manifest.devDependencies };
  const stale: string[] = [];
  for (const name of names) {
    const spec = specs[name];
    if (!spec) {
      stale.push(`${name}: package.json does not list it`);
      continue;
    }
    const installed = read(
      join(root, "node_modules", name, "package.json"),
    )?.version;
    if (!installed) {
      stale.push(`${name}: not installed (run bun install)`);
      continue;
    }
    const range = wanted(spec);
    if (!Bun.semver.satisfies(installed, range))
      stale.push(
        `${name}: node_modules has ${installed}, package.json asks for ${range} (run bun install)`,
      );
  }
  return stale;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const stale = staleTools(root, process.argv.slice(2));
  if (stale.length) {
    console.error(
      `This checkout's tools are not the ones it pins, so it would not check what CI checks:\n${stale.map((line) => `  ${line}`).join("\n")}`,
    );
    process.exit(1);
  }
}
