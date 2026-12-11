/**
 * A job that checks out only a few files runs scripts from them. Every file such a script imports
 * from this repository, every file it runs from beside itself (scripts/gh.ts runs scripts/gh.sh),
 * every script a step of the job names, and every file an action it checks out runs from its own
 * folder (`${{ github.action_path }}/...`) must be in the same checkout, or the job dies on "Cannot
 * find module" or "No such file" before it does anything.
 *
 * Moving every gh call onto scripts/gh.sh (scripts/ci-downloads.test.ts) gave the release freeze's
 * script, the release refs, the release note check and the stop-on-failure action a file each to
 * bring. This reads every `sparse-checkout` in every workflow and action, so a new import anywhere
 * is caught on the pull request that adds it.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

// biome-ignore lint/suspicious/noExplicitAny: a workflow's YAML, read for its checkout steps alone
const parse = (text: string): any => Bun.YAML.parse(text);

const ROOT = resolve(import.meta.dir, "..");

function yamlFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];
  const out: string[] = [];
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) out.push(...yamlFiles(path));
    else if (/\.ya?ml$/.test(name)) out.push(path);
  }
  return out;
}

type Step = {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  name?: string;
};
type Checkout = { where: string; paths: string[]; runs: string[] };

// The workflow expression a checkout of this same repository names (a literal, not a template).
const THIS_REPOSITORY = ["$", "{{ github.repository }}"].join("");

/**
 * Every job (or composite action) whose checkouts of this repository are all sparse: the paths it
 * checks out, and what its steps run.
 */
function sparseCheckouts(): Checkout[] {
  const out: Checkout[] = [];
  const files = [
    ...yamlFiles(join(ROOT, ".github", "workflows")),
    ...yamlFiles(join(ROOT, ".github", "actions")),
  ];
  for (const file of files) {
    const doc = parse(readFileSync(file, "utf8")) ?? {};
    const stepLists: { name: string; steps: Step[] }[] = [];
    for (const [id, job] of Object.entries(doc.jobs ?? {})) {
      const steps = (job as { steps?: Step[] }).steps;
      if (Array.isArray(steps)) stepLists.push({ name: id, steps });
    }
    if (Array.isArray(doc.runs?.steps))
      stepLists.push({ name: "runs", steps: doc.runs.steps });
    for (const { name, steps } of stepLists) {
      const ours = steps.filter(
        (step) =>
          step.uses?.startsWith("actions/checkout") &&
          // A checkout of another repository holds none of this repository's files.
          (typeof step.with?.repository !== "string" ||
            String(step.with.repository).includes(THIS_REPOSITORY)),
      );
      if (ours.length === 0) continue;
      const sparse = ours.map((step) => step.with?.["sparse-checkout"]);
      if (!sparse.every((value) => typeof value === "string")) continue;
      const paths = (sparse as string[])
        .flatMap((value) => value.split("\n"))
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"));
      out.push({
        where: `${relative(ROOT, file)} > ${name}`,
        paths,
        runs: [
          ...steps.flatMap((step) =>
            typeof step.run === "string" ? [step.run] : [],
          ),
          ...steps.flatMap((step) =>
            /^[.$]\/\.github\/actions\//.test(step.uses ?? "")
              ? [`uses ${(step.uses as string).slice(2)}`]
              : [],
          ),
        ],
      });
    }
  }
  return out;
}

const IMPORT =
  /(?:import|export)[^"'`;]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;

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
const ACTION_PATH = /\$\{\{\s*github\.action_path\s*\}\}\/([^\s"'`]+)/g;

/**
 * The repository files a script or an action needs: itself, everything it imports by a relative
 * path, every file it names beside itself, and every file an action runs from its own folder.
 */
function needs(entry: string): string[] {
  const seen = new Set<string>();
  const queue = [resolve(ROOT, entry)];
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
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(IMPORT)) {
      const target = resolveLocal(file, (match[1] ?? match[2]) as string);
      if (target) queue.push(target);
    }
    for (const match of text.matchAll(BESIDE))
      queue.push(join(dirname(file), match[1] as string));
  }
  return [...seen].map((file) => relative(ROOT, file));
}

function covered(file: string, paths: string[]): boolean {
  return paths.some((path) => {
    const p = path.replace(/\/+$/, "");
    return file === p || file.startsWith(`${p}/`);
  });
}

/** The scripts and actions of this repository a job's steps run, by path. */
function named(runs: string[]): string[] {
  const out = new Set<string>();
  for (const run of runs)
    for (const line of run.split("\n")) {
      if (/^\s*#/.test(line)) continue;
      for (const match of line.matchAll(
        /(?:^|[\s"'(=])((?:scripts|\.github\/actions)\/[\w./-]+?)(?=["'\s);]|$)/g,
      )) {
        const path = (match[1] as string).replace(/\/$/, "");
        if (existsSync(join(ROOT, path))) out.add(path);
      }
    }
  return [...out];
}

describe("a job that checks out a few files has every file its scripts need", () => {
  const checkouts = sparseCheckouts();

  test("the workflows have sparse checkouts to check", () => {
    expect(checkouts.length).toBeGreaterThan(0);
  });

  test("every script a sparse job runs, and every file those import or run, is checked out", () => {
    const missing: string[] = [];
    for (const { where, paths, runs } of checkouts) {
      const entries = new Set([
        ...paths.filter(
          (path) =>
            /\.[cm]?[jt]sx?$/.test(path) ||
            /^\.github\/actions\/[\w-]+\/?$/.test(path),
        ),
        ...named(runs),
      ]);
      for (const entry of entries)
        for (const file of needs(entry))
          if (!covered(file, paths))
            missing.push(`${where}: ${entry} needs ${file}`);
    }
    expect(missing).toEqual([]);
  });

  test("the rule catches the stop-on-failure action checked out without scripts/gh.sh", () => {
    expect(needs(".github/actions/stop-on-failure")).toContain(
      "scripts/gh.sh",
    );
    expect(needs("scripts/release-freeze.ts")).toEqual(
      expect.arrayContaining(["scripts/gh.ts", "scripts/gh.sh"]),
    );
    expect(
      covered("scripts/gh.sh", [".github/actions/stop-on-failure"]),
    ).toBe(false);
  });
});
