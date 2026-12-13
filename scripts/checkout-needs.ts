/**
 * The files of this repository a script or an action needs beside it to run: what it imports by a
 * relative path, what it runs from beside itself, and what an action runs from its own folder. A
 * checkout that takes only some files (a sparse checkout here, or a repository that fetches a few of
 * these files) must take all of them, or the job dies on "Cannot find module" or "No such file"
 * before it does anything. scripts/sparse-checkout-imports.test.ts holds this repository's own
 * sparse checkouts to it, and scripts/fetched-by-other-repos.test.ts the fetches listed in
 * .github/fetched-by-other-repos.json.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "..");

const IMPORT =
  /(?:import|export)[^"'`;]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|\bimport\s*["']([^"']+)["']/g;

function resolveLocal(from: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const base = resolve(dirname(from), specifier);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.js`,
    join(base, "index.ts"),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return base;
}

/** A file a script runs from beside itself: `join(import.meta.dir, "gh.sh")` (scripts/gh.ts). */
const BESIDE =
  /import\.meta\.dir,\s*["']([\w-][\w.-]*\.(?:sh|ts|js|json))["']/g;
/** A file an action runs from its own folder: `${{ github.action_path }}/../../../scripts/gh.sh`. */
export const ACTION_PATH = /\$\{\{\s*github\.action_path\s*\}\}\/([^\s"'`]+)/g;
/**
 * A file a shell script runs or sources from beside itself: `"$(dirname "${BASH_SOURCE[0]}")/gh.sh"`,
 * `. "$(dirname "$0")/require-bash.sh"`, `"$here/retry.sh"`.
 */
export const SHELL_BESIDE =
  /(?:\$\(dirname "\$\{BASH_SOURCE\[0\]\}"\)|\$\(dirname "\$0"\)|\$\{?here\}?|\$\{?HERE\}?)\/((?:\.\.\/)*[\w-][\w.-]*(?:\/[\w-][\w.-]*)*)/g;

/**
 * The repository files a script or an action needs: itself, everything it imports by a relative
 * path, every file it names beside itself, and every file an action runs from its own folder.
 */
export function needs(entry: string, root = ROOT): string[] {
  const seen = new Set<string>();
  const queue = [resolve(root, entry)];
  while (queue.length) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!existsSync(file)) continue;
    if (statSync(file).isDirectory()) {
      // An action's folder: what its action.yml runs from beside itself.
      const action = join(file, "action.yml");
      if (!existsSync(action)) continue;
      for (const match of readFileSync(action, "utf8").matchAll(ACTION_PATH)) {
        const target = resolve(file, match[1] as string);
        if (!target.startsWith(file)) queue.push(target);
      }
      continue;
    }
    const text = readFileSync(file, "utf8");
    if (/\.sh$/.test(file)) {
      for (const match of text.matchAll(SHELL_BESIDE)) {
        const target = resolve(dirname(file), match[1] as string);
        if (existsSync(target) && statSync(target).isDirectory()) continue;
        queue.push(target);
      }
      continue;
    }
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    for (const match of text.matchAll(IMPORT)) {
      const target = resolveLocal(
        file,
        (match[1] ?? match[2] ?? match[3]) as string,
      );
      if (target) queue.push(target);
    }
    for (const match of text.matchAll(BESIDE))
      queue.push(join(dirname(file), match[1] as string));
  }
  return [...seen].map((file) => relative(root, file));
}

/** Whether a checkout of `paths` (files or folders) holds `file`. */
export function covered(file: string, paths: string[]): boolean {
  return paths.some((path) => {
    const p = path.replace(/\/+$/, "");
    return file === p || file.startsWith(`${p}/`);
  });
}

/** The scripts and actions of this repository a job's steps run, by path. */
export function named(runs: string[], root = ROOT): string[] {
  const out = new Set<string>();
  for (const run of runs)
    for (const line of run.split("\n")) {
      if (/^\s*#/.test(line)) continue;
      for (const match of line.matchAll(
        /(?:^|[\s"'(=])((?:scripts|\.github\/actions)\/[\w./-]+?)(?=["'\s);]|$)/g,
      )) {
        const path = (match[1] as string).replace(/\/$/, "");
        if (existsSync(join(root, path))) out.add(path);
      }
    }
  return [...out];
}
