import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Starts processes (scripts/test-timeouts.ts): a few dozen git runs and a local fetch a test.
setDefaultTimeout(30_000);

/*
 * GUARDS ON MAIN'S TIP MERGES A PULL REQUEST ONTO ITS OWN BASE (scripts/guard-base.sh), run for
 * real: guards.yml's own step, on repositories built here. FOUND 15 Dec 2026: every pull request into
 * harness-cc was merged onto main's tip, and each time main changed a file harness-cc had changed too
 * the check went red on every pull request into harness-cc (#4087, #4088), until someone merged main
 * into harness-cc. A pull request into main is merged onto main's tip, exactly as before.
 */
const ROOT = join(import.meta.dir, "..");
const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  RETRY_ATTEMPTS: "1",
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
const tempDir = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `guard-base-${name}-`));
  dirs.push(dir);
  return dir;
};

const run = (cmd: string[], cwd: string, env: Record<string, string> = {}) => {
  const result = Bun.spawnSync(cmd, {
    cwd,
    env: { ...ENV, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    stdout: result.stdout.toString().trim(),
    out: `${result.stdout}${result.stderr}`,
  };
};
const gitIn =
  (dir: string) =>
  (...args: string[]) => {
    const result = run(
      ["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args],
      dir,
    );
    expect({ args, out: result.out, code: result.code }).toMatchObject({
      code: 0,
    });
    return result.stdout;
  };

/** The scripts the guard's step runs, as this repository has them. */
const SCRIPTS = ["scripts/guard-base.sh", "scripts/retry.sh"];

/** guards.yml's own step that merges the pull request onto its base, whole. */
function guardStep(): string {
  const wf = Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows/guards.yml"), "utf8"),
  ) as { jobs: { guards: { steps: { id?: string; run?: string }[] } } };
  const step = wf.jobs.guards.steps.find((s) => s.id === "tip");
  expect(step?.run).toContain("guard-base.sh");
  return step?.run ?? "";
}

/**
 * This repository in small: main and harness-cc each change `shared.ts` their own way since they
 * forked, and a pull request off harness-cc adds a file. The clone is checked out at the pull
 * request's head, as guards.yml's checkout leaves it.
 */
function repositories(): string {
  const origin = tempDir("origin");
  const git = gitIn(origin);
  git("init", "-q", "-b", "main");
  for (const path of SCRIPTS) {
    mkdirSync(join(origin, dirname(path)), { recursive: true });
    copyFileSync(join(ROOT, path), join(origin, path));
  }
  const write = (path: string, text: string, message: string) => {
    writeFileSync(join(origin, path), text);
    git("add", "-A");
    git("commit", "-q", "-m", message);
  };
  write("shared.ts", "export const room = 1;\n", "fork");
  git("checkout", "-q", "-b", "harness-cc");
  write("shared.ts", "export const room = 2; // harness-cc\n", "harness-cc");
  git("checkout", "-q", "-b", "pr");
  write("feature.ts", "export const feature = true;\n", "the pull request");
  git("checkout", "-q", "main");
  write("shared.ts", "export const room = 3; // main\n", "main moves on");
  const clone = tempDir("clone");
  gitIn(clone)("clone", "-q", "--branch", "pr", origin, ".");
  return clone;
}

const guard = (clone: string, baseRef: string) => {
  const githubEnv = join(tempDir("env"), "env");
  const githubOutput = join(tempDir("output"), "output");
  writeFileSync(githubEnv, "");
  writeFileSync(githubOutput, "");
  const head = gitIn(clone)("rev-parse", "HEAD");
  const result = run(["bash", "-c", guardStep()], clone, {
    BASE_REF: baseRef,
    GITHUB_ENV: githubEnv,
    GITHUB_OUTPUT: githubOutput,
    HEAD_SHA: head,
  });
  return {
    ...result,
    env: readFileSync(githubEnv, "utf8"),
    outputs: readFileSync(githubOutput, "utf8"),
  };
};

const guardBase = (...args: string[]) =>
  run(["bash", join(ROOT, "scripts/guard-base.sh"), ...args], ROOT);

describe("guards on main's tip merges a pull request onto its own base", () => {
  test("a pull request into harness-cc merges onto harness-cc's tip, though main has moved past it", () => {
    const clone = repositories();
    const result = guard(clone, "harness-cc");
    expect({ code: result.code, out: result.out }).toMatchObject({ code: 0 });
    expect(result.env).toContain("TIP=the pull request merged onto harness-cc");
    expect(result.outputs).toBe(
      `sha=${gitIn(clone)("rev-parse", "FETCH_HEAD")}\ncheckout=${gitIn(clone)("rev-parse", "HEAD")}\n`,
    );
    expect(readFileSync(join(clone, "shared.ts"), "utf8")).toContain(
      "harness-cc",
    );
  });

  test("the same pull request onto main's tip conflicts, as every pull request into harness-cc did", () => {
    const clone = repositories();
    const result = guard(clone, "main");
    expect(result.code).toBe(1);
    expect(result.out).toContain("does not merge cleanly onto main's tip");
  });

  test("a dispatch (no base: the sweep's, only for pull requests into main) merges onto main", () => {
    expect(guardBase("").stdout).toBe("main");
    expect(guardBase().stdout).toBe("main");
    expect(guardBase("main").stdout).toBe("main");
    expect(
      readFileSync(join(ROOT, "scripts/guards-on-tip.ts"), "utf8"),
    ).toContain('baseRefName: "main"');
  });

  test("a base that is not a branch name is refused, never handed to git", () => {
    for (const bad of ["--upload-pack=touch x", "main; rm -rf .", "a b"])
      expect({ bad, code: guardBase(bad).code }).toEqual({ bad, code: 2 });
  });
});
