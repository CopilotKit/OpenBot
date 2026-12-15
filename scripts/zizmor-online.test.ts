/**
 * ZIZMOR ASKS GITHUB ABOUT A `uses:` LINE ONCE A DAY. Its online audits ask GitHub's REST API about
 * each action and version a workflow uses (/advisories, one request each; 21 for every workflow
 * here), from the Actions token's hour every workflow shares. Every run audited every workflow
 * online, up to 35 runs an hour on 11 Dec 2026, most of them a pull request pushed again with the
 * same `uses:` lines. The workflows' own steps run here in a checkout shaped as a pull request's (a
 * merge commit onto its base), with the list the Actions cache hands back
 * (scripts/zizmor-online.sh), and a zizmor that records how it was asked and counts the REST
 * requests the real one makes for that (scripts/fixtures/zizmor/fake-zizmor.sh, matched to zizmor
 * 1.32.0's own requests), held to .github/api-budgets.json.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Each test starts processes (scripts/test-timeouts.test.ts): a loaded runner's spawns take longer than bun's 5 s.
setDefaultTimeout(30_000);

const ROOT = join(import.meta.dir, "..");
const FAKE = join(import.meta.dir, "fixtures/zizmor/fake-zizmor.sh");
const BUDGETS = JSON.parse(
  readFileSync(join(ROOT, ".github/api-budgets.json"), "utf8"),
) as Record<string, { rest: number }>;
const WORKFLOW = ".github/workflows/security_zizmor.yml";
const DAILY = ".github/workflows/zizmor-advisories.yml";

const work = mkdtempSync(join(tmpdir(), "zizmor-online-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

type Step = {
  name?: string;
  id?: string;
  run?: string;
  uses?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
};
const stepsOf = (file: string) =>
  (
    Bun.YAML.parse(readFileSync(join(ROOT, file), "utf8")) as {
      jobs: Record<string, { steps: Step[] }>;
    }
  ).jobs.zizmor?.steps ?? [];
function stepOf(file: string, name: string) {
  const step = stepsOf(file).find((s) => s.name === name);
  if (!step?.run) throw new Error(`no step ${name} in ${file}`);
  return step;
}
/** A step's env with its `${{ }}` filled from `values` (an expression not given is empty). */
const envOf = (step: Step, values: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(step.env ?? {}).map(([key, value]) => [
      key,
      String(value).replace(
        /\$\{\{\s*([^}]+?)\s*\}\}/g,
        (_, name: string) => values[name] ?? "",
      ),
    ]),
  );

const step = stepOf(WORKFLOW, "Run zizmor");
const daily = stepOf(DAILY, "Run zizmor, online audits included");

const CHECKOUT =
  "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1";
const SETUP_BUN =
  "oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2.2.0";
const CACHE =
  "actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0";
const workflow = (name: string, ...uses: string[]) =>
  `name: ${name}\njobs:\n  j:\n    steps:\n${uses.map((u) => `      - uses: ${u}\n`).join("")}      - uses: ./.github/actions/x\n`;
const BASE = {
  ".github/workflows/a.yml": workflow("a", CHECKOUT, SETUP_BUN),
  ".github/workflows/b.yml": workflow("b", CHECKOUT),
  ".github/actions/x/action.yml":
    "name: x\nruns:\n  using: composite\n  steps:\n    - run: true\n",
  "README.md": "base\n",
};

function checkout(changes: Record<string, string>) {
  const repo = mkdtempSync(join(work, "repo-"));
  const git = (...args: string[]) => {
    const done = Bun.spawnSync(["git", "-C", repo, ...args], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (done.exitCode !== 0) throw new Error(done.stderr.toString());
  };
  const write = (path: string, text: string) => {
    mkdirSync(join(repo, path, ".."), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "ci@example.com");
  git("config", "user.name", "ci");
  for (const [path, text] of Object.entries(BASE)) write(path, text);
  mkdirSync(join(repo, "scripts"));
  for (const script of ["zizmor.sh", "zizmor-online.sh"])
    symlinkSync(join(ROOT, "scripts", script), join(repo, "scripts", script));
  git("add", "-A");
  git("commit", "-qm", "base");
  git("checkout", "-qb", "pr");
  for (const [path, text] of Object.entries(changes)) write(path, text);
  git("add", "-A");
  git("commit", "-qm", "the pull request");
  // refs/pull/N/merge: the pull request merged onto its base, the base its first parent (as a
  // push's squashed commit has main before it).
  git("checkout", "-q", "main");
  git("merge", "-q", "--no-ff", "-m", "merge", "pr");
  return repo;
}

/** One run of `which` (a workflow's step), with `audited` as the list the cache handed back. */
function run(
  event: string,
  changes: Record<string, string>,
  {
    which = step,
    audited,
    env = {},
  }: { which?: Step; audited?: string[]; env?: Record<string, string> } = {},
) {
  const repo = checkout(changes);
  const temp = mkdtempSync(join(work, "runner-"));
  if (audited) {
    mkdirSync(join(temp, "zizmor-audited"));
    writeFileSync(join(temp, "zizmor-audited/uses"), `${audited.join("\n")}\n`);
  }
  const output = join(temp, "output");
  writeFileSync(output, "");
  const done = Bun.spawnSync(["bash", "-c", which.run ?? ""], {
    cwd: repo,
    env: {
      ...process.env,
      ...envOf(which, {
        "github.token": "t",
        "github.event_name": event,
        "runner.temp": temp,
      }),
      ZIZMOR: FAKE,
      FAKE_ZIZMOR_DIR: repo,
      ZIZMOR_FIRST_DELAY: "0",
      ZIZMOR_ATTEMPTS: "1",
      GITHUB_OUTPUT: output,
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const lines = (path: string) => {
    try {
      return readFileSync(path, "utf8").trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  return {
    exit: done.exitCode,
    asked: lines(join(repo, "asked")),
    requests: lines(join(repo, "requests")).reduce(
      (sum, n) => sum + Number(n),
      0,
    ),
    saved: readFileSync(output, "utf8").includes("save=true"),
    audited: lines(join(temp, "zizmor-audited/uses")),
  };
}
const flags = "--min-severity low --config .github/zizmor.yml --no-progress";
const offline = `${flags} --no-online-audits .`;

describe("zizmor's online audits (security_zizmor.yml, zizmor-advisories.yml)", () => {
  test("a pull request: every offline audit on every workflow, the online ones on the files whose uses: it added, and those lines go on today's list", () => {
    const result = run("pull_request", {
      ".github/workflows/b.yml": workflow("b", CHECKOUT, CACHE),
      ".github/actions/x/action.yml": "name: x changed\n",
      "README.md": "changed\n",
    });
    expect(result.exit).toBe(0);
    expect(result.asked).toEqual([offline, `${flags} .github/workflows/b.yml`]);
    // actions/checkout and actions/cache, each at its version.
    expect(result.requests).toBe(2);
    expect(result.saved).toBe(true);
    expect(result.audited).toEqual([CACHE, CHECKOUT].sort());
  });

  test("the same pull request pushed again asks GitHub nothing: its uses: lines passed today", () => {
    const changes = {
      ".github/workflows/b.yml": workflow("b", CHECKOUT, CACHE),
    };
    const first = run("pull_request", changes);
    const again = run("pull_request", changes, { audited: first.audited });
    expect(again.exit).toBe(0);
    expect(again.asked).toEqual([offline]);
    expect(again.requests).toBe(0);
    expect(again.requests).toBeLessThanOrEqual(
      BUDGETS[
        "zizmor online audits, per run whose added uses: lines passed today"
      ]?.rest ?? -1,
    );
    expect(again.saved).toBe(false);
  });

  test("a line the daily run passed is not asked about again; a new one beside it is, with its file", () => {
    const bumped =
      "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2";
    const result = run(
      "pull_request",
      {
        ".github/workflows/a.yml": workflow("a", CHECKOUT, SETUP_BUN, bumped),
        ".github/workflows/b.yml": workflow("b", CHECKOUT, CACHE),
      },
      { audited: [CHECKOUT, CACHE, SETUP_BUN] },
    );
    expect(result.exit).toBe(0);
    expect(result.asked).toEqual([offline, `${flags} .github/workflows/a.yml`]);
    expect(result.requests).toBe(3);
    expect(result.audited).toContain(bumped);
  });

  test("a change to a workflow but no uses: line, or to no workflow, asks GitHub nothing", () => {
    for (const event of ["pull_request", "push"])
      for (const changes of [
        {
          ".github/workflows/b.yml": BASE[".github/workflows/b.yml"].replace(
            "name: b",
            "name: b2",
          ),
        },
        { "README.md": "changed\n" },
      ] as Record<string, string>[]) {
        const result = run(event, changes);
        expect(result.exit).toBe(0);
        expect(result.asked).toEqual([offline]);
        expect(result.requests).toBe(0);
      }
  });

  test("a push to main: as a pull request, only the lines it added that no run passed today", () => {
    const changes = {
      ".github/workflows/a.yml": workflow("a", CHECKOUT, SETUP_BUN, CACHE),
    };
    const first = run("push", changes);
    expect(first.exit).toBe(0);
    expect(first.asked).toEqual([offline, `${flags} .github/workflows/a.yml`]);
    expect(first.requests).toBe(3);
    const next = run("push", changes, { audited: first.audited });
    expect(next.asked).toEqual([offline]);
    expect(next.requests).toBe(0);
  });

  test("a finding fails the run, and its lines stay off today's list", () => {
    const result = run(
      "pull_request",
      { ".github/workflows/b.yml": workflow("b", CHECKOUT, CACHE) },
      { env: { FAKE_ZIZMOR_FINDING: "13" } },
    );
    expect(result.exit).toBe(13);
    expect(result.saved).toBe(false);
  });

  test("GitHub refusing the online audits passes on the offline ones, and nothing goes on today's list", () => {
    const result = run(
      "pull_request",
      { ".github/workflows/b.yml": workflow("b", CHECKOUT, CACHE) },
      { env: { FAKE_ZIZMOR_REFUSE: "1" } },
    );
    expect(result.exit).toBe(0);
    expect(result.asked).toEqual([
      offline,
      `${flags} .github/workflows/b.yml`,
      `--no-online-audits ${flags} .github/workflows/b.yml`,
    ]);
    expect(result.saved).toBe(false);
    expect(result.audited).toEqual([]);
  });

  test("the daily advisories run audits everything online whatever today's list holds, and writes the list", () => {
    for (const event of ["schedule", "workflow_dispatch"]) {
      const result = run(
        event,
        { "README.md": "changed\n" },
        { which: daily, audited: [CHECKOUT, SETUP_BUN] },
      );
      expect(result.exit).toBe(0);
      expect(result.asked).toEqual([`${flags} .`]);
      expect(result.requests).toBe(2);
      expect(result.saved).toBe(true);
      expect(result.audited).toEqual([CHECKOUT, SETUP_BUN].sort());
    }
  });

  // The list is the day's, and a new zizmor, configuration or script starts a new one; restore and
  // save name the same file; the daily run restores nothing.
  test("today's list is keyed by the UTC day, zizmor's version and configuration, and restored and saved as one", () => {
    const hashed =
      "hashFiles('.github/zizmor.yml', '.github/zizmor-requirements.txt', 'scripts/zizmor.sh', 'scripts/zizmor-online.sh')";
    const tools = `\${{ ${hashed} }}`;
    const path = `\${{ runner.temp }}/zizmor-audited`;
    const prefix = `\${{ steps.audited.outputs.prefix }}`;
    for (const file of [WORKFLOW, DAILY]) {
      const steps = stepsOf(file);
      const key = steps.find((s) => s.id === "audited");
      expect(key?.env?.TOOLS).toBe(tools);
      const temp = mkdtempSync(join(work, "runner-"));
      const output = join(temp, "output");
      writeFileSync(output, "");
      const today = () => new Date().toISOString().slice(0, 10);
      const before = today();
      const done = Bun.spawnSync(["bash", "-c", key?.run ?? ""], {
        env: { ...process.env, TOOLS: "abc", GITHUB_OUTPUT: output },
      });
      expect(done.exitCode).toBe(0);
      // The UTC day (a run across midnight may name either side of it).
      expect(
        [before, today()].map((day) => `prefix=zizmor-online-abc-${day}-`),
      ).toContain(readFileSync(output, "utf8").trim());
      const restore = steps.find((s) =>
        s.uses?.startsWith("actions/cache/restore@"),
      );
      const save = steps.find((s) => s.uses?.startsWith("actions/cache/save@"));
      const audit = steps.find((s) => s.id === "zizmor");
      expect(audit?.env?.ZIZMOR_AUDITED).toBe(`${path}/uses`);
      expect(save?.with?.path).toBe(path);
      expect(save?.with?.key?.startsWith(prefix)).toBe(true);
      expect(save?.if).toBe("steps.zizmor.outputs.save == 'true'");
      if (file === DAILY) {
        expect(restore).toBeUndefined();
      } else {
        expect(restore?.with?.path).toBe(path);
        expect(restore?.with?.key).toBe(save?.with?.key);
        expect(restore?.with?.["restore-keys"]).toBe(prefix);
      }
    }
  });

  test("the stand-in asks as zizmor 1.32.0 did over this repository's own workflows: 21 requests, every one an advisory", () => {
    const dir = mkdtempSync(join(work, "tree-"));
    const done = Bun.spawnSync(["bash", FAKE, ...flags.split(" "), "."], {
      cwd: ROOT,
      env: { ...process.env, FAKE_ZIZMOR_DIR: dir },
    });
    expect(done.exitCode).toBe(0);
    const requests = Number(readFileSync(join(dir, "requests"), "utf8"));
    // Measured on 12 Dec 2026 (rate_limit and RUST_LOG=debug); a new action or version moves it.
    expect(requests).toBeGreaterThan(10);
    expect(requests).toBeLessThanOrEqual(
      BUDGETS["zizmor online audits, per daily run over every workflow"]
        ?.rest ?? -1,
    );
  });
});
