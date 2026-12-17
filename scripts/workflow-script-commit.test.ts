/**
 * A job runs its scripts from the same commit its workflow file came from, or reads the list of
 * files to check out from the commit it checks out. Never a list written in the workflow for files
 * at a branch that moves.
 *
 * On 17 Dec 2026 openbot-backend pull request 2828 gave main-red.ts a new import (run-order.ts),
 * and added it to the sparse checkout of main is green. Its check on pull request 2819 had started
 * before that landed. GitHub had read the workflow from main as it was (without run-order.ts in the
 * list), the checkout then fetched `main` as it was a moment later (with the new import), and the
 * check died on "Cannot find module './run-order'". The workflow came from commit N and the
 * scripts from commit N+1.
 *
 * Where a workflow file comes from main at the event (pull_request_target, workflow_run, schedule,
 * status, workflow_dispatch on main), the fix is `ref: ${{ github.sha }}`: GitHub sets GITHUB_SHA
 * to the commit it read the workflow from. Where the workflow is the pull request's own but the rule
 * must be main's now (main-is-green.yml, release-freeze-check.yml), the list comes from main too:
 * the job checks out .github/fetched-by-other-repos.json alone, then adds the files it names to the
 * same checkout, at the same commit.
 *
 * The first part holds every workflow to that. The second runs main-is-green.yml's own fetch step
 * on a repository whose main moved on, and shows the list written in the workflow dying where the
 * list from main does not.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { covered, needs } from "./checkout-needs";

// It starts git and bun (scripts/test-timeouts.ts).
setDefaultTimeout(30_000);

const ROOT = join(import.meta.dir, "..");
const LIST = ".github/fetched-by-other-repos.json";
// biome-ignore lint/suspicious/noExplicitAny: a workflow's YAML, read for its checkout steps alone
const parse = (text: string): any => Bun.YAML.parse(text);

type Step = {
  uses?: string;
  run?: string;
  name?: string;
  with?: Record<string, unknown>;
};

/** A ref that names a branch, which moves, rather than the commit the workflow came from. */
const moving = (ref: unknown, otherRepository: boolean): boolean => {
  if (ref === undefined || ref === null || ref === "")
    // With no ref, a checkout of this repository takes the event's commit; another repository's,
    // its default branch.
    return otherRepository;
  const text = String(ref);
  if (!text.includes("${{")) return !/^[0-9a-f]{40}$/.test(text);
  return /'[^']+'|default_branch|github\.(ref|ref_name|head_ref|base_ref)\b/.test(
    text,
  );
};

/** Files a job runs: code and the actions it checks out. Data (SQL, JSON, keys) is not run. */
const runnable = (path: string) =>
  /\.([cm]?[jt]sx?|sh|py)$/.test(path) || /^\.github\/actions\//.test(path);

/** Every sparse checkout in a workflow that takes scripts from a branch that moves. */
export function problems(text: string, where: string): string[] {
  const doc = parse(text) ?? {};
  const out: string[] = [];
  for (const [id, job] of Object.entries(doc.jobs ?? {})) {
    for (const step of ((job as { steps?: Step[] }).steps ?? []) as Step[]) {
      if (!step.uses?.startsWith("actions/checkout")) continue;
      const sparse = step.with?.["sparse-checkout"];
      if (typeof sparse !== "string") continue;
      const repository = step.with?.repository;
      const other =
        typeof repository === "string" &&
        !repository.includes("github.repository");
      if (!moving(step.with?.ref, other)) continue;
      const paths = sparse
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"));
      // The list alone: the job adds what it names from the same commit.
      if (paths.length === 1 && paths[0] === LIST) continue;
      const scripts = paths.filter(runnable);
      if (scripts.length > 0)
        out.push(
          `${where} > ${id}: checks out ${scripts.join(", ")} at ${String(step.with?.ref ?? "the default branch")}, which can be newer than this file`,
        );
    }
  }
  return out;
}

const workflows = () =>
  readdirSync(join(ROOT, ".github", "workflows"))
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => ({
      where: `.github/workflows/${name}`,
      text: readFileSync(join(ROOT, ".github", "workflows", name), "utf8"),
    }));

describe("a job runs its scripts from the commit its workflow came from", () => {
  test("no workflow here checks out scripts it lists at a branch that moves", () => {
    expect(
      workflows().flatMap(({ where, text }) => problems(text, where)),
    ).toEqual([]);
  });

  test("the rule catches the checkout that broke openbot-backend pull request 2819, and passes its fixes", () => {
    const checkout = (ref: string, sparse: string) => `
jobs:
  check:
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
        with:
          ref: ${ref}
          sparse-checkout: |
${sparse
  .split("\n")
  .map((line) => `            ${line}`)
  .join("\n")}
`;
    // A workflow expression, written so it is not read as a template placeholder.
    const expression = (body: string) => ["$", `{{ ${body} }}`].join("");
    const scripts = "scripts/main-red.ts\nscripts/gh.sh";
    expect(
      problems(
        checkout(
          expression("github.event.merge_group.base_sha || 'main'"),
          scripts,
        ),
        "2819",
      ),
    ).toHaveLength(1);
    expect(problems(checkout("main", scripts), "main")).toHaveLength(1);
    expect(
      problems(
        checkout(expression("github.event.repository.default_branch"), scripts),
        "default",
      ),
    ).toHaveLength(1);
    expect(
      problems(
        checkout(
          expression("github.event.merge_group.base_sha || github.sha"),
          scripts,
        ),
        "sha",
      ),
    ).toEqual([]);
    expect(problems(checkout("main", LIST), "list")).toEqual([]);
    expect(problems(checkout("main", "server/drizzle/*.sql"), "data")).toEqual(
      [],
    );
  });
});

describe("pull requests behind main still carry the lists their workflows wrote", () => {
  // main-is-green.yml and release-freeze-check.yml as every pull request opened before 17 Dec 2026
  // has them: lists written in the workflow, for main's scripts. Such a pull request runs its own
  // copy until it catches up with main, so main's two scripts build from these lists alone.
  const OLD_LISTS: Record<string, string[]> = {
    "scripts/main-is-green.ts": [
      "scripts/main-is-green.ts",
      "scripts/gh.ts",
      "scripts/gh.sh",
    ],
    "scripts/release-freeze.ts": [
      "scripts/release-freeze.ts",
      "scripts/release-images.ts",
      "scripts/fetch-retry.ts",
      "scripts/release-files.sh",
      "scripts/pull-image.sh",
      "scripts/retry.sh",
      "scripts/gh.ts",
      "scripts/gh.sh",
      "docs/cosign.pub",
    ],
  };

  test("main's main is green and release freeze scripts need nothing those lists leave out", () => {
    const missing = Object.entries(OLD_LISTS).flatMap(([script, list]) =>
      needs(script)
        .filter((file) => !covered(file, list))
        .map((file) => `${script} needs ${file}`),
    );
    expect(missing).toEqual([]);
  });
});

describe("main moved on between the workflow and the checkout", () => {
  const sh = (cwd: string, ...cmd: string[]) => {
    const result = Bun.spawnSync(cmd, {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    });
    return {
      ok: result.exitCode === 0,
      out: `${result.stdout.toString()}${result.stderr.toString()}`,
    };
  };
  const write = (dir: string, path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const list = (files: string[]) =>
    JSON.stringify({ fetches: [{ name: "main-is-green", files }] });

  /** A repository whose main is at N+1: main-is-green.ts now imports run-order.ts. */
  function movedOn(): { dir: string; origin: string } {
    const dir = mkdtempSync(join(tmpdir(), "workflow-script-commit-"));
    const origin = join(dir, "origin");
    mkdirSync(origin);
    sh(origin, "git", "init", "-q", "-b", "main");
    write(origin, LIST, list(["scripts/main-is-green.ts"]));
    write(
      origin,
      "scripts/main-is-green.ts",
      'console.log("main is green");\n',
    );
    sh(origin, "git", "add", "-A");
    sh(origin, "git", "commit", "-q", "-m", "N");
    write(
      origin,
      LIST,
      list(["scripts/main-is-green.ts", "scripts/run-order.ts"]),
    );
    write(
      origin,
      "scripts/run-order.ts",
      'export const rule = "main is green";\n',
    );
    write(
      origin,
      "scripts/main-is-green.ts",
      'import { rule } from "./run-order";\nconsole.log(rule);\n',
    );
    sh(origin, "git", "add", "-A");
    sh(origin, "git", "commit", "-q", "-m", "N+1");
    return { dir, origin };
  }

  /** A sparse checkout of main as it is now, of the paths given. */
  function checkout(
    dir: string,
    origin: string,
    name: string,
    paths: string[],
  ) {
    const work = join(dir, name);
    expect(
      sh(dir, "git", "clone", "-q", "--no-checkout", origin, work).ok,
    ).toBe(true);
    expect(
      sh(work, "git", "sparse-checkout", "set", "--no-cone", ...paths).ok,
    ).toBe(true);
    expect(sh(work, "git", "checkout", "-q", "main").ok).toBe(true);
    return work;
  }

  test("the list from main brings what main's script imports; the list written at N does not", () => {
    const { dir, origin } = movedOn();
    try {
      // main-is-green.yml's own step, as this repository has it.
      const steps: Step[] = parse(
        readFileSync(join(ROOT, ".github/workflows/main-is-green.yml"), "utf8"),
      ).jobs.check.steps;
      const fetch = steps.find((step) => step.run?.includes(LIST))?.run;
      expect(fetch).toBeDefined();

      const fromMain = checkout(dir, origin, "from-main", [LIST]);
      const fetched = sh(
        fromMain,
        "bash",
        "--noprofile",
        "--norc",
        "-eo",
        "pipefail",
        "-c",
        fetch as string,
      );
      expect(fetched.ok).toBe(true);
      const ran = sh(fromMain, "bun", "scripts/main-is-green.ts");
      expect(ran.out).toContain("main is green");
      expect(ran.ok).toBe(true);

      // The old way: the list as the workflow at N wrote it, for main at N+1.
      const fromN = checkout(dir, origin, "from-n", [
        "scripts/main-is-green.ts",
      ]);
      const crashed = sh(fromN, "bun", "scripts/main-is-green.ts");
      expect(crashed.ok).toBe(false);
      expect(crashed.out).toContain("run-order");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
