/**
 * Every attestation this repository signs survives Sigstore failing for a moment, and fails at once
 * on what trying again cannot fix (.github/actions/attest).
 *
 * On 11 Dec 2026, 1.2.17's publish went red 13 times on "InternalError: error creating tlog entry -
 * (500) unexpected result from transparency log" from actions/attest-build-provenance, each run again
 * by hand. The action tries each request only over about 7 seconds, and Rekor's 500s that day came
 * and went over minutes (actions/attest#547).
 *
 * - The action, run the way GitHub runs a composite action: its `if:` conditions and outputs through
 *   GitHub's own expression evaluator (@actions/expressions), its `run:` steps in bash, and each
 *   try of actions/attest-build-provenance through a stand-in that sends the transparency-log entry
 *   to a stand-in Rekor on this machine, which answers as Rekor did that day
 *   (`{"code":500,"message":"unexpected result from transparency log"}`), and fails the way the
 *   action fails on that answer. `sleep` is a stand-in that records how long it was asked to wait.
 * - The class: no workflow or action signs with Sigstore except through .github/actions/attest, every
 *   job that does has the permissions signing needs (a missing one is the error trying again cannot
 *   fix), and no cosign call writes to the transparency log with no back-off.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";

// Each try runs bash (scripts/test-timeouts.test.ts): a loaded runner's spawns take longer than bun's 5 s.
setDefaultTimeout(30_000);

const ROOT = join(import.meta.dir, "..");
const ACTION_DIR = join(ROOT, ".github/actions/attest");
const ATTEST =
  "actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8";
const LOCAL_ACTION = "$/.github/actions/attest";
const DIGEST = `sha256:${"a".repeat(64)}`;
const REKOR_500 = {
  code: 500,
  message: "unexpected result from transparency log",
};

type Step = {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  shell?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
  "continue-on-error"?: boolean;
};
type Action = {
  inputs: Record<string, { default?: string }>;
  outputs: Record<string, { value: string }>;
  runs: { using: string; steps: Step[] };
};

const action = Bun.YAML.parse(
  readFileSync(join(ACTION_DIR, "action.yml"), "utf8"),
) as Action;

const work = mkdtempSync(join(tmpdir(), "attest-test-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Rekor, as it answered on 11 Dec 2026: the first `failures` entries get its 500. */
function rekor(failures: number) {
  let calls = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.method !== "POST" || path !== "/api/v1/log/entries")
        return new Response("not found", { status: 404 });
      calls += 1;
      if (calls <= failures) return Response.json(REKOR_500, { status: 500 });
      return Response.json(
        { "24296fb24b8ad77a": { logIndex: calls, integratedTime: 1 } },
        { status: 201 },
      );
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    calls: () => calls,
    stop: () => server.stop(true),
  };
}

type StepResult = {
  outcome: "success" | "failure" | "skipped";
  conclusion: "success" | "failure" | "skipped";
  outputs: Record<string, string>;
};

/**
 * actions/attest-build-provenance as it behaves for the inputs given: it asks for an OIDC token
 * (failing as it does without `id-token: write`), sends the entry to the transparency log, and on an
 * error answer fails with the line it printed on 11 Dec 2026 (@sigstore/sign's HTTPError, wrapped as
 * an InternalError). On success it writes its bundle and sets its outputs.
 */
async function attestStandIn(
  env: Record<string, string>,
  rekorUrl: string,
  attempt: number,
): Promise<{ ok: boolean; outputs: Record<string, string>; error?: string }> {
  if (!env.ACTIONS_ID_TOKEN_REQUEST_URL)
    return {
      ok: false,
      outputs: {},
      error:
        'Error: missing "id-token" permission. Please add "permissions: id-token: write" to your workflow.',
    };
  // The action sets bundle-path before it signs (src/main.ts), so a try that fails has one too.
  const bundle = join(work, `bundle-${attempt}-${crypto.randomUUID()}.json`);
  const response = await fetch(`${rekorUrl}/api/v1/log/entries`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "dsse", apiVersion: "0.0.1" }),
  });
  if (!response.ok) {
    const body = (await response.json()) as { message?: string };
    return {
      ok: false,
      outputs: { "bundle-path": bundle },
      error: `InternalError: error creating tlog entry - (${response.status}) ${body.message ?? response.statusText}`,
    };
  }
  writeFileSync(bundle, "{}");
  return {
    ok: true,
    outputs: {
      "bundle-path": bundle,
      "attestation-id": String(attempt),
      "attestation-url": `https://github.com/CopilotKit/OpenBot/attestations/${attempt}`,
    },
  };
}

function statusFunctions(failed: boolean) {
  const values: Record<string, boolean> = {
    success: !failed,
    failure: failed,
    always: true,
    cancelled: false,
  };
  return Object.entries(values).map(([name, value]) => ({
    name,
    minArgs: 0,
    maxArgs: 0,
    call: () => new data.BooleanData(value),
  }));
}

const STATUS = /\b(success|failure|always|cancelled)\(\)/;

function evaluate(
  expression: string,
  context: Record<string, unknown>,
  failed: boolean,
): data.ExpressionData {
  const functions = statusFunctions(failed);
  const tree = new Parser(
    new Lexer(expression).lex().tokens,
    Object.keys(context),
    functions,
  ).parse();
  const dictionary = JSON.parse(
    JSON.stringify(context),
    data.reviver,
  ) as data.Dictionary;
  return new Evaluator(
    tree,
    dictionary,
    new Map(functions.map((f) => [f.name, f])),
  ).evaluate();
}

/** GitHub's truthiness: false, 0, '' and null are false. */
function truthy(value: data.ExpressionData): boolean {
  switch (value.kind) {
    case data.Kind.Boolean:
      return (value as data.BooleanData).value;
    case data.Kind.Null:
      return false;
    case data.Kind.Number:
      return (value as unknown as { value: number }).value !== 0;
    case data.Kind.String:
      return value.coerceString() !== "";
    default:
      return true;
  }
}

/** A `${{ ... }}` template, as GitHub fills one in a step's env and with. */
function fill(
  text: string,
  context: Record<string, unknown>,
  failed: boolean,
): string {
  return text.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, body: string) => {
    const value = evaluate(body.trim(), context, failed);
    return value.kind === data.Kind.Null ? "" : value.coerceString();
  });
}

type Run = {
  failed: boolean;
  steps: Record<string, StepResult>;
  outputs: Record<string, string>;
  errors: string[];
  sleeps: number[];
  rekorCalls: number;
};

/**
 * The action, run step by step as GitHub runs a composite action: a step's `if` (with `success()`
 * implied when it names no status function) decides whether it runs; `continue-on-error` keeps a
 * failure from failing the steps after it; the action fails when a step fails without it.
 */
async function runAction(options: {
  inputs: Record<string, string>;
  failures: number;
  idToken?: boolean;
  cwd?: string;
}): Promise<Run> {
  const server = rekor(options.failures);
  const bin = mkdtempSync(join(work, "bin-"));
  const sleepLog = join(bin, "sleeps");
  writeFileSync(sleepLog, "");
  writeFileSync(
    join(bin, "sleep"),
    `#!/usr/bin/env bash\nprintf '%s\\n' "$1" >> "${sleepLog}"\n`,
  );
  chmodSync(join(bin, "sleep"), 0o755);
  const inputs = Object.fromEntries(
    Object.entries(action.inputs).map(([name, input]) => [
      name,
      options.inputs[name] ?? input.default ?? "",
    ]),
  );
  const steps: Record<string, StepResult> = {};
  const errors: string[] = [];
  let failed = false;
  let anonymous = 0;
  const runnerEnv: Record<string, string> = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: process.env.HOME ?? work,
    ...(options.idToken === false
      ? {}
      : {
          ACTIONS_ID_TOKEN_REQUEST_URL: "https://pipelines.example/token",
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "token",
        }),
  };
  try {
    for (const step of action.runs.steps) {
      const id = step.id ?? `__${anonymous++}`;
      const context = {
        inputs,
        steps,
        github: { action_path: ACTION_DIR },
      };
      let condition = (step.if ?? "success()").trim();
      condition = condition.replace(/^\$\{\{([\s\S]*)\}\}$/, "$1").trim();
      if (!STATUS.test(condition)) condition = `success() && (${condition})`;
      if (!truthy(evaluate(condition, context, failed))) {
        steps[id] = { outcome: "skipped", conclusion: "skipped", outputs: {} };
        continue;
      }
      const env = Object.fromEntries(
        Object.entries(step.env ?? {}).map(([key, value]) => [
          key,
          fill(String(value), context, failed),
        ]),
      );
      let ok: boolean;
      let outputs: Record<string, string> = {};
      if (step.run !== undefined) {
        expect(step.shell).toBe("bash");
        const result = spawnSync(
          "bash",
          ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run],
          {
            cwd: options.cwd ?? work,
            env: { ...runnerEnv, ...env },
            encoding: "utf8",
          },
        );
        for (const line of `${result.stdout}`.split("\n"))
          if (line.startsWith("::error::"))
            errors.push(line.slice("::error::".length));
        ok = result.status === 0;
      } else {
        expect(step.uses).toBe(ATTEST);
        const result = await attestStandIn(
          { ...runnerEnv, ...env },
          server.url,
          Object.keys(steps).length,
        );
        if (result.error) errors.push(result.error);
        ok = result.ok;
        outputs = result.outputs;
      }
      const tolerated = !ok && step["continue-on-error"] === true;
      steps[id] = {
        outcome: ok ? "success" : "failure",
        conclusion: ok || tolerated ? "success" : "failure",
        outputs,
      };
      if (!ok && !tolerated) failed = true;
    }
    const context = { inputs, steps, github: { action_path: ACTION_DIR } };
    const outputs = Object.fromEntries(
      Object.entries(action.outputs).map(([name, output]) => [
        name,
        fill(output.value, context, failed),
      ]),
    );
    return {
      failed,
      steps,
      outputs,
      errors,
      sleeps: readFileSync(sleepLog, "utf8")
        .split("\n")
        .filter(Boolean)
        .map(Number),
      rekorCalls: server.calls(),
    };
  } finally {
    server.stop();
  }
}

const TRANSIENT =
  "InternalError: error creating tlog entry - (500) unexpected result from transparency log";

describe(".github/actions/attest, run the way GitHub runs it", () => {
  test("Rekor's 500, twice: it waits 15 then 30 seconds, signs on the third try, and hands on that try's bundle", async () => {
    const run = await runAction({
      inputs: {
        "subject-name": "ghcr.io/copilotkit/openbot-x",
        "subject-digest": DIGEST,
        "push-to-registry": "true",
      },
      failures: 2,
    });
    expect(run.failed).toBe(false);
    expect(run.rekorCalls).toBe(3);
    expect(run.sleeps).toEqual([15, 30]);
    expect(run.errors).toEqual([TRANSIENT, TRANSIENT]);
    expect(run.steps["attempt-3"]?.outcome).toBe("success");
    expect(run.steps["attempt-4"]?.outcome).toBe("skipped");
    expect(run.outputs["bundle-path"]).toBe(
      run.steps["attempt-3"]?.outputs["bundle-path"] ?? "missing",
    );
    expect(readFileSync(run.outputs["bundle-path"] ?? "", "utf8")).toBe("{}");
  });

  test("Rekor answering at once: one try, no wait", async () => {
    const run = await runAction({
      inputs: {
        "subject-name": "ghcr.io/copilotkit/openbot-x",
        "subject-digest": DIGEST,
      },
      failures: 0,
    });
    expect(run.failed).toBe(false);
    expect(run.rekorCalls).toBe(1);
    expect(run.sleeps).toEqual([]);
    expect(run.outputs["bundle-path"]).toBe(
      run.steps["attempt-1"]?.outputs["bundle-path"] ?? "missing",
    );
  });

  test("Rekor's 500 that does not clear: five tries, 15, 30, 60 and 120 seconds apart, and the job fails", async () => {
    const run = await runAction({
      inputs: {
        "subject-name": "ghcr.io/copilotkit/openbot-x",
        "subject-digest": DIGEST,
      },
      failures: 99,
    });
    expect(run.failed).toBe(true);
    expect(run.rekorCalls).toBe(5);
    expect(run.sleeps).toEqual([15, 30, 60, 120]);
    expect(run.steps["attempt-5"]?.conclusion).toBe("failure");
    expect(run.outputs["bundle-path"]).toBe("");
  });

  test("no id-token permission fails at once: nothing is sent to Rekor and nothing waits", async () => {
    const run = await runAction({
      inputs: {
        "subject-name": "ghcr.io/copilotkit/openbot-x",
        "subject-digest": DIGEST,
      },
      failures: 0,
      idToken: false,
    });
    expect(run.failed).toBe(true);
    expect(run.rekorCalls).toBe(0);
    expect(run.sleeps).toEqual([]);
    expect(run.steps["attempt-1"]?.outcome).toBe("skipped");
  });

  test("a subject trying again cannot fix fails at once: a path naming no file, a malformed digest, a digest with no name", async () => {
    const empty = mkdtempSync(join(work, "release-"));
    const cases: Record<string, string>[] = [
      {
        "subject-path":
          "release-assets/release-manifest.json\nrelease-assets/*.tgz",
      },
      {
        "subject-name": "ghcr.io/copilotkit/openbot-x",
        "subject-digest": "sha256:abc",
      },
      { "subject-digest": DIGEST },
      {},
    ];
    for (const inputs of cases) {
      const run = await runAction({ inputs, failures: 0, cwd: empty });
      expect(run.failed).toBe(true);
      expect(run.rekorCalls).toBe(0);
      expect(run.sleeps).toEqual([]);
    }
  });

  test("a path that names files signs them, as publish-release's list does", async () => {
    const release = mkdtempSync(join(work, "release-"));
    mkdirSync(join(release, "release-assets"));
    writeFileSync(join(release, "release-assets/release-manifest.json"), "{}");
    writeFileSync(join(release, "release-assets/openbot-1.0.0.tgz"), "chart");
    const run = await runAction({
      inputs: {
        "subject-path":
          "release-assets/release-manifest.json\nrelease-assets/release-charts.json\nrelease-assets/*.tgz\n",
      },
      failures: 1,
      cwd: release,
    });
    expect(run.failed).toBe(false);
    expect(run.rekorCalls).toBe(2);
    expect(run.sleeps).toEqual([15]);
  });

  test("a statement of our own (images.yml's promotion): a checksums file and a predicate, tried again like provenance", async () => {
    const dir = mkdtempSync(join(work, "promotion-"));
    writeFileSync(
      join(dir, "subjects.txt"),
      `${"a".repeat(64)}  ghcr.io/copilotkit/openbot-x\n${"b".repeat(64)}  ghcr.io/copilotkit/openbot-y\n`,
    );
    writeFileSync(join(dir, "promotion.json"), "{}");
    const promotion = {
      "subject-checksums": "subjects.txt",
      "predicate-type": "https://open.bot/attestations/promotion/v1",
      "predicate-path": "promotion.json",
    };
    const run = await runAction({ inputs: promotion, failures: 1, cwd: dir });
    expect(run.failed).toBe(false);
    expect(run.rekorCalls).toBe(2);
    expect(run.sleeps).toEqual([15]);
    // Every try hands the three to actions/attest-build-provenance, which passes them to actions/attest.
    for (const step of action.runs.steps.filter((each) => each.uses))
      for (const name of Object.keys(promotion))
        expect(step.with?.[name]).toBe(`\${{ inputs.${name} }}`);

    // What trying again cannot fix fails at once: a predicate with no file, a type with no predicate,
    // a checksums file that is missing or malformed, a checksums file beside a digest.
    writeFileSync(join(dir, "bad.txt"), "sha256:abc ghcr.io/x\n");
    const broken: Record<string, string>[] = [
      { ...promotion, "predicate-path": "missing.json" },
      {
        "subject-checksums": "subjects.txt",
        "predicate-type": promotion["predicate-type"],
      },
      { ...promotion, "subject-checksums": "missing.txt" },
      { ...promotion, "subject-checksums": "bad.txt" },
      {
        ...promotion,
        "subject-name": "ghcr.io/copilotkit/openbot-x",
        "subject-digest": DIGEST,
      },
    ];
    for (const inputs of broken) {
      const failed = await runAction({ inputs, failures: 0, cwd: dir });
      expect(failed.failed).toBe(true);
      expect(failed.rekorCalls).toBe(0);
      expect(failed.sleeps).toEqual([]);
    }
  });

  test("every try is the same pinned action with the same inputs, and only the last can fail the job", () => {
    const tries = action.runs.steps.filter((step) => step.uses !== undefined);
    expect(tries.length).toBe(5);
    for (const [index, step] of tries.entries()) {
      expect(step.uses).toBe(ATTEST);
      expect(step.with).toEqual(tries[0]?.with ?? {});
      expect(step["continue-on-error"] === true).toBe(index < tries.length - 1);
    }
  });
});

// ---- The class: every Sigstore signature goes through the back-off, with what it needs ----

type Job = {
  permissions?: Record<string, string> | string;
  steps?: Step[];
};
type Workflow = {
  permissions?: Record<string, string> | string;
  jobs?: Record<string, Job>;
};

function yamlFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...yamlFiles(path));
    else if (/\.ya?ml$/.test(entry.name)) out.push(path);
  }
  return out;
}

const GITHUB_FILES = yamlFiles(join(ROOT, ".github")).map((path) =>
  relative(ROOT, path),
);
/** The actions that sign with Sigstore: GitHub's attestation actions. */
const SIGNS = /^actions\/attest(-build-provenance|-sbom)?@/;

describe("every Sigstore signature goes through .github/actions/attest", () => {
  test("no workflow or action uses an attestation action directly", () => {
    const found: string[] = [];
    for (const file of GITHUB_FILES) {
      if (file === ".github/actions/attest/action.yml") continue;
      const parsed = Bun.YAML.parse(readFileSync(join(ROOT, file), "utf8")) as
        | (Workflow & { runs?: { steps?: Step[] } })
        | null;
      const steps = [
        ...Object.values(parsed?.jobs ?? {}).flatMap((job) => job?.steps ?? []),
        ...(parsed?.runs?.steps ?? []),
      ];
      for (const step of steps)
        if (typeof step?.uses === "string" && SIGNS.test(step.uses))
          found.push(
            `${file}: "${step.name ?? step.id ?? step.uses}" signs with ${step.uses} once; use ${LOCAL_ACTION}, which tries again when Sigstore fails for a moment`,
          );
    }
    expect(found).toEqual([]);
  });

  test("every job that signs can: id-token and attestations, and packages and one image's digest to push to the registry", () => {
    const found: string[] = [];
    let signing = 0;
    for (const file of GITHUB_FILES.filter((f) =>
      f.startsWith(".github/workflows/"),
    )) {
      const parsed = Bun.YAML.parse(
        readFileSync(join(ROOT, file), "utf8"),
      ) as Workflow;
      for (const [name, job] of Object.entries(parsed?.jobs ?? {})) {
        for (const step of job?.steps ?? []) {
          if (step?.uses !== LOCAL_ACTION) continue;
          signing += 1;
          const permissions = job.permissions ?? parsed.permissions ?? {};
          const grants = (scope: string) =>
            permissions === "write-all" ||
            (typeof permissions === "object" && permissions[scope] === "write");
          const needs = ["id-token", "attestations"];
          if (String(step.with?.["push-to-registry"]) === "true") {
            needs.push("packages");
            // The action pushes one image's attestation: one subject, by its digest.
            if (!step.with?.["subject-digest"] || step.with?.["subject-path"])
              found.push(
                `${file}: job ${name} pushes to the registry, which takes exactly one image, named by subject-name and subject-digest`,
              );
          }
          for (const scope of needs)
            if (!grants(scope))
              found.push(
                `${file}: job ${name} signs without \`${scope}: write\`, which no try can make up for`,
              );
        }
      }
    }
    // images.yml's manifests and publish-release's source provenance.
    expect(signing).toBeGreaterThanOrEqual(2);
    expect(found).toEqual([]);
  });

  test("no cosign call writes to the transparency log once, with no back-off", () => {
    const COSIGN_WRITE = /\bcosign\s+(sign|attest|sign-blob|attest-blob)\b/;
    const scanned = [
      ...GITHUB_FILES,
      ...readdirSync(join(ROOT, "scripts"))
        .filter((name) => /\.(sh|ts)$/.test(name) && !name.endsWith(".test.ts"))
        .map((name) => `scripts/${name}`),
    ];
    const found: string[] = [];
    for (const file of scanned) {
      const lines = readFileSync(join(ROOT, file), "utf8").split("\n");
      for (const [index, line] of lines.entries()) {
        if (/^\s*(#|\/\/|\*)/.test(line) || !COSIGN_WRITE.test(line)) continue;
        if (/--tlog-upload=false\b/.test(line)) continue;
        found.push(
          `${file}:${index + 1}: cosign writes to Sigstore's transparency log once; try it again with a back-off of seconds to minutes, as .github/actions/attest does, or sign with --tlog-upload=false`,
        );
      }
    }
    expect(found).toEqual([]);
  });
});
