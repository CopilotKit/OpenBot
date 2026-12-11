/**
 * Repositories that fetch these files take some of this repository's files on their own, without
 * the rest of it: .github/fetched-by-other-repos.json lists each fetch and the exact files it takes.
 * A listed file that gains an import, a file it sources or a script it runs, all outside its fetch,
 * breaks every one of those repositories at once, and nothing in this repository's own CI notices:
 * its jobs have the whole repository.
 *
 * FOUND, 11 Dec 2026: scripts/release-freeze.ts began importing ./gh (the shared retries), and a
 * repository that fetched release-freeze.ts alone failed its required "release freeze" check on
 * every pull request with "Cannot find module './gh'". This copies each fetch's files alone into an
 * empty folder and builds and resolves them there, as such a repository's job does, and holds every
 * import, sourced file and run script of a listed file to the same fetch.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { covered, named, needs, ROOT } from "./checkout-needs";

setDefaultTimeout(15_000);

type Fetch = {
  name: string;
  what: string;
  ref: string;
  runs: string[];
  files: string[];
};

const MANIFEST = ".github/fetched-by-other-repos.json";
const fetches: Fetch[] = JSON.parse(
  readFileSync(join(ROOT, MANIFEST), "utf8"),
).fetches;

// biome-ignore lint/suspicious/noExplicitAny: a workflow's or an action's YAML, read for its steps
const parse = (text: string): any => Bun.YAML.parse(text);

type Step = { run?: string; uses?: string };

/** What a listed workflow or action runs: its steps' scripts, and the local actions it uses. */
function stepsOf(file: string): { runs: string[]; actions: string[] } {
  const doc = parse(readFileSync(join(ROOT, file), "utf8")) ?? {};
  const steps: Step[] = [
    ...Object.values(doc.jobs ?? {}).flatMap(
      (job) => (job as { steps?: Step[] }).steps ?? [],
    ),
    ...(doc.runs?.steps ?? []),
  ];
  return {
    runs: steps.flatMap((step) =>
      typeof step.run === "string" ? [step.run] : [],
    ),
    actions: steps.flatMap((step) =>
      /^\.\/\.github\/actions\//.test(step.uses ?? "")
        ? [(step.uses as string).slice(2).replace(/\/$/, "")]
        : [],
    ),
  };
}

/** The scripts and actions a fetch runs: its files, the scripts its runs name, and what its YAML runs. */
function entries(fetch: Fetch): string[] {
  const out = new Set([...fetch.files, ...named(fetch.runs)]);
  for (const file of fetch.files.filter((f) => /\.ya?ml$/.test(f))) {
    const { runs, actions } = stepsOf(file);
    for (const path of [...named(runs), ...actions]) out.add(path);
  }
  return [...out];
}

/** Every file a fetch's scripts import, source or run that the fetch does not take. */
function unlisted(fetch: Fetch): string[] {
  const missing: string[] = [];
  for (const entry of entries(fetch))
    for (const file of needs(entry))
      if (!covered(file, fetch.files))
        missing.push(`${fetch.name}: ${entry} needs ${file}`);
  return missing;
}

/**
 * Copies a fetch's files alone into an empty folder, then builds each script there with no
 * packages installed and checks that every file a script imports, sources or runs, and every
 * script its steps run, is in the folder.
 */
function unresolved(fetch: Fetch): string[] {
  const dir = mkdtempSync(join(tmpdir(), "fetched-"));
  const problems: string[] = [];
  try {
    for (const file of fetch.files) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      copyFileSync(join(ROOT, file), join(dir, file));
    }
    for (const file of fetch.files) {
      if (/\.[cm]?[jt]sx?$/.test(file)) {
        const built = Bun.spawnSync(
          [
            process.execPath,
            "build",
            join(dir, file),
            "--target",
            "bun",
            "--outdir",
            join(dir, ".built"),
          ],
          { cwd: dir, stdout: "pipe", stderr: "pipe" },
        );
        if (built.exitCode !== 0)
          problems.push(
            `${fetch.name}: ${file} does not build alone: ${built.stderr.toString().trim().split("\n").slice(0, 3).join(" | ")}`,
          );
      }
      if (/\.sh$/.test(file)) {
        const syntax = Bun.spawnSync(["bash", "-n", join(dir, file)], {
          stdout: "pipe",
          stderr: "pipe",
        });
        if (syntax.exitCode !== 0)
          problems.push(
            `${fetch.name}: ${file}: ${syntax.stderr.toString().trim()}`,
          );
      }
    }
    for (const entry of entries(fetch)) {
      if (!existsSync(join(dir, entry))) {
        problems.push(`${fetch.name}: runs ${entry}, which it does not take`);
        continue;
      }
      for (const file of needs(entry, dir))
        if (!existsSync(join(dir, file)))
          problems.push(
            `${fetch.name}: ${entry} needs ${file}, which is not there`,
          );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return problems;
}

describe("the files repositories that fetch these files take run on their own", () => {
  test("every fetch is named once and takes files that exist", () => {
    expect(fetches.length).toBeGreaterThan(0);
    const names = fetches.map((fetch) => fetch.name);
    expect(new Set(names).size).toBe(names.length);
    for (const fetch of fetches) {
      expect(fetch.files.length).toBeGreaterThan(0);
      expect(
        fetch.files.filter((file) => !existsSync(join(ROOT, file))),
      ).toEqual([]);
    }
  });

  test("each fetch's files, alone in an empty folder, build and find every file they import, source or run", () => {
    expect(fetches.flatMap(unresolved)).toEqual([]);
  });

  test("a file a fetch takes imports, sources and runs only files the same fetch takes", () => {
    expect(fetches.flatMap(unlisted)).toEqual([]);
  });

  test("the release freeze fetched as release-freeze.ts alone, as it was before scripts/gh.ts, fails both", () => {
    const freeze = fetches.find(
      (fetch) => fetch.name === "release-freeze",
    ) as Fetch;
    const alone = { ...freeze, files: ["scripts/release-freeze.ts"] };
    expect(unresolved(alone).join("\n")).toContain("does not build alone");
    expect(unlisted(alone)).toEqual(
      expect.arrayContaining([
        "release-freeze: scripts/release-freeze.ts needs scripts/gh.ts",
        "release-freeze: scripts/release-freeze.ts needs scripts/gh.sh",
      ]),
    );
  });
});
