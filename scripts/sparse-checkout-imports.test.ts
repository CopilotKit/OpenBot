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
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { covered, named, needs, ROOT } from "./checkout-needs";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

// biome-ignore lint/suspicious/noExplicitAny: a workflow's YAML, read for its checkout steps alone
const parse = (text: string): any => Bun.YAML.parse(text);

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

// The list of the files each fetch takes, and the files a job's steps add from it by fetch name
// (`select(.name == "main-is-green")`).
const LIST = ".github/fetched-by-other-repos.json";
const listed = (script: string): string[] => {
  const { fetches } = JSON.parse(readFileSync(join(ROOT, LIST), "utf8")) as {
    fetches: { name: string; files: string[] }[];
  };
  const names = [...script.matchAll(/\.name == "([\w-]+)"/g)].map((m) => m[1]);
  return fetches
    .filter((fetch) => names.includes(fetch.name))
    .flatMap((fetch) => fetch.files);
};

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
      const runs = steps.flatMap((step) =>
        typeof step.run === "string" ? [step.run] : [],
      );
      const paths = (sparse as string[])
        .flatMap((value) => value.split("\n"))
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"));
      // A job that checks out the list alone adds the files a fetch of it names, with git, from the
      // same commit (main-is-green.yml): those are checked out too.
      if (paths.includes(LIST)) paths.push(...listed(runs.join("\n")));
      out.push({
        where: `${relative(ROOT, file)} > ${name}`,
        paths,
        runs: [
          ...runs,
          // A `./` action runs from the checkout. A `$/` action comes from the workflow's own
          // commit, whole, checkout or none (shuffled-tests.yml's seed job runs one with no
          // checkout at all), so a sparse checkout needs none of its files.
          ...steps.flatMap((step) =>
            /^\.\/\.github\/actions\//.test(step.uses ?? "")
              ? [`uses ${(step.uses as string).slice(2)}`]
              : [],
          ),
        ],
      });
    }
  }
  return out;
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
    expect(needs(".github/actions/stop-on-failure")).toContain("scripts/gh.sh");
    expect(needs("scripts/release-freeze.ts")).toEqual(
      expect.arrayContaining(["scripts/gh.ts", "scripts/gh.sh"]),
    );
    expect(covered("scripts/gh.sh", [".github/actions/stop-on-failure"])).toBe(
      false,
    );
  });
});
