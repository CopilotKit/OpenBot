/**
 * ONE CI PROCESS. The CI pieces listed in .github/shared-ci.json are kept here once, and another
 * repository that runs the same process uses them pinned to a commit of this one rather than keeping
 * a copy. Copies drift: the same stop-on-failure action lived in two repositories, and a fix made in
 * one (a cancel GitHub accepted and never applied) never reached the other.
 *
 * What a caller meets is held here, by running the pieces as a caller runs them:
 * - a shared workflow is called with the caller's `github` context and token, and checks nothing out
 *   (a checkout in a called workflow fetches the caller's repository, not this one);
 * - a shared action is fetched whole at its commit and run from there, so the scripts it runs are its
 *   own, found from its own folder, never from the caller's checkout;
 * - nothing shared names another repository, a secret or a variable: it is configured by its inputs.
 *
 * Reusable workflows: https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations
 * Composite actions: https://docs.github.com/en/actions/sharing-automations/creating-actions/creating-a-composite-action
 */
import { afterAll, describe, expect, test, setDefaultTimeout } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fakeGitHub, OWN, ownRun, type Step, stepEnv } from "./fake-gh-runs";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (182 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const THIS = "CopilotKit/OpenBot";
/**
 * Public open-source projects a shared piece builds from, at a pinned commit and hash: what they name
 * is a dependency's source, not a caller's repository. libfaketime moves the Date bomb's clock
 * (scripts/date-bomb.ts).
 */
const UPSTREAM_SOURCES = new Set(["wolfcw/libfaketime"]);
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const yaml = <T>(path: string) => Bun.YAML.parse(read(path)) as T;

const shared = JSON.parse(read(".github/shared-ci.json")) as {
  workflows: string[];
  actions: string[];
  scripts: string[];
  modules: string[];
  pending?: Record<string, number>;
};
/** The modules on this tree: a pending one is listed before its pull request lands. */
const modules = shared.modules.filter(
  (path) => existsSync(join(ROOT, path)) || !(path in (shared.pending ?? {})),
);

type Inputs = Record<string, Record<string, unknown>>;
type Workflow = {
  on: {
    workflow_dispatch?: { inputs?: Inputs };
    workflow_call?: { inputs?: Inputs };
  };
  jobs: Record<string, { steps?: (Step & { uses?: string })[] }>;
};
type Action = {
  inputs?: Inputs;
  runs: {
    using: string;
    steps: (Step & { uses?: string; shell?: string })[];
  };
};

const workflowPath = (file: string) => `.github/workflows/${file}`;
const actionPath = (name: string) => `.github/actions/${name}/action.yml`;
const sharedFiles = [
  ...shared.workflows.map(workflowPath),
  ...shared.actions.map(actionPath),
  ...shared.scripts,
  ...modules,
];

describe("every shared piece is here, and works from another repository", () => {
  test("each entry of .github/shared-ci.json exists", () => {
    expect(sharedFiles.length).toBeGreaterThan(0);
    for (const path of sharedFiles)
      expect({ path, exists: existsSync(join(ROOT, path)) }).toEqual({
        path,
        exists: true,
      });
  });

  test("a module not on this tree is pending, with the pull request that adds it", () => {
    for (const path of shared.modules) {
      const here = existsSync(join(ROOT, path));
      const pull = shared.pending?.[path];
      expect({ path, ok: here || Number.isInteger(pull) }).toEqual({
        path,
        ok: true,
      });
    }
    // Pending names only modules.
    for (const path of Object.keys(shared.pending ?? {}))
      expect(shared.modules).toContain(path);
  });

  test.each(modules)(
    "%s imports only packages, Node and Bun, and other shared pieces, so it runs from a submodule",
    (path) => {
      const text = read(path);
      const shareable = new Set([...shared.scripts, ...shared.modules]);
      const local = [
        ...text.matchAll(
          /(?:^|\n)\s*(?:import|export)[^"'`]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g,
        ),
      ]
        .map((match) => match[1] ?? match[2] ?? "")
        .filter((specifier) => specifier.startsWith("."))
        .map((specifier) =>
          relative(
            ROOT,
            resolve(ROOT, dirname(path), specifier).replace(/(\.ts)?$/, ".ts"),
          ),
        )
        .filter((target) => !shareable.has(target));
      // A module importing a file of this repository that is not shared would break in the
      // caller the day that file changes shape; share it too, or don't import it.
      expect({ path, unshared: local }).toEqual({ path, unshared: [] });
    },
  );

  test.each(shared.workflows)(
    "%s is callable with the inputs its dispatch takes, and checks nothing out",
    (file) => {
      const workflow = yaml<Workflow>(workflowPath(file));
      expect(workflow.on.workflow_call).toBeDefined();
      // The caller's own file takes the dispatch and passes the same inputs through.
      if (workflow.on.workflow_dispatch)
        expect(workflow.on.workflow_call?.inputs).toEqual(
          workflow.on.workflow_dispatch.inputs,
        );
      for (const job of Object.values(workflow.jobs))
        for (const step of job.steps ?? []) {
          // A called workflow's checkout and its `./` and `$/` actions are the caller's repository's.
          expect(step.uses ?? "").not.toMatch(/^actions\/checkout@|^[.$]\//);
        }
    },
  );

  test.each(shared.actions)(
    "%s runs only what it brings: no action of the caller's checkout, no script outside its commit",
    (name) => {
      const action = yaml<Action>(actionPath(name));
      expect(action.runs.using).toBe("composite");
      for (const step of action.runs.steps) {
        // `./` in an action from another repository is the caller's workspace, and `$/` the
        // caller's workflow's repository.
        expect(step.uses ?? "").not.toMatch(/^[.$]\//);
        // A script it runs is named from its own folder, and is in this repository.
        for (const value of Object.values(step.env ?? {})) {
          const match = /\$\{\{\s*github\.action_path\s*\}\}\/(\S+)/.exec(
            value,
          );
          if (!match) continue;
          const target = resolve(
            ROOT,
            ".github/actions",
            name,
            match[1] as string,
          );
          expect(target.startsWith(`${ROOT}/`)).toBe(true);
          expect(existsSync(target)).toBe(true);
        }
        expect(step.run ?? "").not.toMatch(/\bbun scripts\//);
      }
    },
  );

  test("nothing shared names another repository, a secret or a variable", () => {
    for (const path of sharedFiles) {
      const text = read(path);
      // Another repository by name (`owner/repo` before `/.github`, `.git`, or in a URL path).
      const named = [
        ...text.matchAll(
          /github\.com\/([\w.-]+\/[\w.-]+)|\b([\w.-]+\/[\w.-]+)(?=\/\.github\/|\.git\b)/g,
        ),
      ]
        .map((match) => (match[1] ?? match[2] ?? "").replace(/\.git$/, ""))
        .filter((repo) => !/^(docs\.github\.com|en|actions)\//.test(repo))
        .filter((repo) => repo.toLowerCase() !== THIS.toLowerCase())
        .filter((repo) => !UPSTREAM_SOURCES.has(repo))
        .filter((repo) => !repo.startsWith("<owner>"));
      expect({ path, named }).toEqual({ path, named: [] });
      expect({ path, secrets: /secrets\.|vars\./.test(text) }).toEqual({
        path,
        secrets: false,
      });
    }
  });
});

describe("Stop a run, called by another repository, cancels the caller's run there", () => {
  const CALLER = "example/caller";
  const fake = fakeGitHub(CALLER);
  afterAll(fake.cleanup);
  const workflow = yaml<Workflow>(workflowPath("stop-run.yml"));
  const step = workflow.jobs.stop?.steps?.find((one) =>
    one.run?.includes("/actions/runs/$RUN_ID/cancel"),
  );

  test("the caller's context names the caller's run and repository", () => {
    const env = stepEnv(step, {
      "github.token": "caller-token",
      "github.repository": CALLER,
      "inputs.run_id": String(OWN),
      "inputs.job": "tests (3)",
    });
    const after = fake.bash(step?.run ?? "", { ...env, EVERY: "0" }, [
      ownRun(fake, "ci.yml", 2),
    ]);
    expect(after.cancelled).toEqual([String(OWN)]);
    expect(after.calls.every((call) => !call.includes(THIS))).toBe(true);
  });
});

describe("the flaky tests watch, used from another repository, runs its own script", () => {
  const work = mkdtempSync(join(tmpdir(), "shared-ci-"));
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  test("from the action's own copy of this repository, on the caller's repository", async () => {
    // As the runner lays out an action of another repository: the whole repository at its commit,
    // under _actions/<owner>/<repo>/<ref>. The caller's workspace has no scripts at all.
    const copy = join(work, "_actions", THIS, "0123abc");
    mkdirSync(join(copy, ".github/actions"), { recursive: true });
    mkdirSync(join(copy, "scripts"), { recursive: true });
    cpSync(
      join(ROOT, ".github/actions/flaky-tests-watch"),
      join(copy, ".github/actions/flaky-tests-watch"),
      { recursive: true },
    );
    for (const script of [
      "flaky-tests.ts",
      "flaky-tests-watch.ts",
      "ci-tick.ts",
      "exit-written.ts",
      "fetch-retry.ts",
    ])
      cpSync(join(ROOT, "scripts", script), join(copy, "scripts", script));
    const workspace = join(work, "caller");
    mkdirSync(workspace);

    const calls: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        calls.push(`${request.method} ${url.pathname}`);
        const headers = {
          "content-type": "application/json",
          "x-ratelimit-remaining": "4000",
        };
        if (/\/actions\/runs\/\d+$/.test(url.pathname))
          return new Response(
            JSON.stringify({
              id: 77,
              check_suite_id: 88,
              html_url: "https://example.test/run/77",
              event: "merge_group",
              head_repository: { full_name: "example/caller" },
              conclusion: "success",
            }),
            { headers },
          );
        if (url.pathname.endsWith("/check-runs"))
          return new Response(
            JSON.stringify({ total_count: 0, check_runs: [] }),
            { headers },
          );
        return new Response("[]", { headers });
      },
    });
    try {
      const action = yaml<Action>(actionPath("flaky-tests-watch"));
      // The action's own step, after the steps that put Bun on the runner.
      const run = action.runs.steps.findLast((one) => one.run);
      const env = stepEnv(run, {
        "inputs.token": "caller-token",
        "inputs.jobs": "^tests \\(",
        "inputs.run": "77",
        "inputs.dry-run": "true",
        "github.action_path": join(copy, ".github/actions/flaky-tests-watch"),
      });
      const proc = Bun.spawn(["bash", "-c", run?.run ?? ""], {
        cwd: workspace,
        env: {
          PATH: process.env.PATH ?? "",
          HOME: process.env.HOME ?? "",
          ...env,
          GITHUB_REPOSITORY: "example/caller",
          GITHUB_API_URL: `http://127.0.0.1:${server.port}`,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const said = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      expect(said).not.toContain("Stopped:");
      // It read the run and its checks, in the caller's repository, and finished.
      expect(calls).toEqual([
        "GET /repos/example/caller/actions/runs/77",
        "GET /repos/example/caller/check-suites/88/check-runs",
      ]);
      expect(said).toContain("### Flaky tests");
      expect(
        calls.every((call) => call.includes("/repos/example/caller/")),
      ).toBe(true);
    } finally {
      server.stop(true);
    }
  });
});
