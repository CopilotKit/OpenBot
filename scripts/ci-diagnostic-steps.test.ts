import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (351 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/**
 * FOUND ON CI (2026-12-10): an end-to-end job whose 18 journeys all passed went red on the step that
 * read back the runner's samples: the artifact service answered "GetSignedArtifactURL ... (404) Not
 * Found: artifact not found" for an artifact the run had just listed. A step that only reports on the
 * run turned a green test run red. The same holds for this repository's steps that read back the
 * run's artifacts or upload evidence on a passing run.
 *
 * The rule, for every workflow and composite action:
 * - a diagnostic step (samples, timings, summaries, evidence uploads, reading back what the run
 *   uploaded) says so with `CI_STEP: diagnostic` in its env, has `continue-on-error: true`, and runs
 *   its command through scripts/ci-diagnostic.sh, which warns instead of failing and retries a read
 *   back;
 * - every step that reads the run's artifacts or telemetry, or uploads evidence on a run that may
 *   have passed, is either diagnostic or named below as required, with the reason. A new one that is
 *   neither fails this test.
 */

const ROOT = join(import.meta.dir, "..");
const HELPER = join(ROOT, "scripts", "ci-diagnostic.sh");

type Step = {
  name?: string;
  id?: string;
  uses?: string;
  run?: string;
  if?: string | boolean;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
  "continue-on-error"?: unknown;
};
type Located = { file: string; job: string; step: Step; key: string };

const label = (step: Step) =>
  step.name ??
  step.id ??
  (step.with?.name
    ? `${step.uses?.split("@")[0]} ${step.with.name}`
    : undefined) ??
  step.uses ??
  step.run?.trim().split("\n")[0] ??
  "?";

function workflowFiles(): string[] {
  const files: string[] = [];
  const workflows = join(ROOT, ".github", "workflows");
  // ci-reads: .github/workflows/** .github/actions/**
  for (const file of readdirSync(workflows))
    if (/\.ya?ml$/.test(file)) files.push(join(".github", "workflows", file));
  const actions = join(ROOT, ".github", "actions");
  for (const dir of existsSync(actions) ? readdirSync(actions) : [])
    for (const name of ["action.yml", "action.yaml"])
      if (existsSync(join(actions, dir, name)))
        files.push(join(".github", "actions", dir, name));
  return files.sort();
}

function allSteps(): Located[] {
  const found: Located[] = [];
  for (const file of workflowFiles()) {
    const doc = parse(readFileSync(join(ROOT, file), "utf8")) as {
      jobs?: Record<string, { steps?: Step[] }>;
      runs?: { steps?: Step[] };
    };
    const groups: [string, Step[]][] = [
      ...Object.entries(doc?.jobs ?? {}).map(
        ([job, body]): [string, Step[]] => [job, body?.steps ?? []],
      ),
      ...(doc?.runs?.steps
        ? [["(action)", doc.runs.steps] as [string, Step[]]]
        : []),
    ];
    for (const [job, steps] of groups)
      for (const step of steps)
        found.push({
          file,
          job,
          step,
          key: `${file} | ${job} | ${label(step)}`,
        });
  }
  return found;
}

// A read of the run's artifacts: through the API, @actions/artifact or gh. Looked for in the step and
// in the local scripts it runs.
const READS_ARTIFACTS =
  /listArtifacts|downloadArtifact|getArtifact\(|actions\/artifacts|\/artifacts\?|runs\/\S+\/artifacts|gh run download/;
// The run's samples and telemetry: looked for in the step itself.
const TELEMETRY =
  /runner-samples|runner-sampler|scripts\/ci-watch|scripts\/ci-budget|actions\/ci-watch|actions\/ci-budget|flaky-tests-watch/;
// Local scripts a step runs, read one level deep.
const SCRIPT = /(?:\.github|scripts|e2e)\/[\w./-]+\.(?:sh|ts|mjs|js)/g;

const own = (step: Step) =>
  `${step.uses ?? ""}\n${step.run ?? ""}\n${String(step.with?.script ?? "")}`;

function withScripts(step: Step): string {
  const scripts = [...own(step).matchAll(SCRIPT)]
    .map(([path]) => join(ROOT, path))
    .filter((path) => path !== HELPER && existsSync(path))
    .map((path) => readFileSync(path, "utf8"));
  return [own(step), ...scripts].join("\n");
}

/** Why a step must be classified, or undefined when it reads nothing about the run. */
function reads(step: Step): string | undefined {
  const uses = step.uses ?? "";
  if (uses.startsWith("actions/download-artifact@"))
    return "downloads an artifact";
  // An upload that runs when the job passed too: a failed upload would fail a green job.
  if (
    uses.startsWith("actions/upload-artifact@") &&
    /always\(\)|!\s*cancelled\(\)|success\(\)/.test(String(step.if ?? ""))
  )
    return "uploads evidence on a passing run too";
  if (TELEMETRY.test(own(step)))
    return "reads or keeps the run's samples or telemetry";
  if (READS_ARTIFACTS.test(withScripts(step)))
    return "reads the run's artifacts";
  return undefined;
}

const diagnostic = (step: Step) => step.env?.CI_STEP === "diagnostic";

// Readers that are the job's real work, not a report on it: a failure here is a real failure.
const REQUIRED: Record<string, string> = {
  ".github/actions/flaky-tests-quarantine/action.yml | (action) | The tests set aside, as the first job read them":
    "the tests set aside; without them a known flaky test fails the job",
  ".github/workflows/ci.yml | test-total | actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333":
    "the shards' test counts, which decide the suite's result",
  ".github/workflows/desktop-build.yml | app | Download the pinned image manifest":
    "the image manifest the app is built against",
  ".github/workflows/desktop-macos-signing.yml | publish | actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333":
    "the signed disk images it publishes",
  ".github/workflows/native-part-publish.yml | runtime-mac | Prepare approved native runtime input":
    "the approved native input the runtime is built from",
  ".github/workflows/native-part-publish.yml | runtime-windows-stage | Prepare approved native runtime input":
    "the approved Windows input the unsigned runtime is built from",
  ".github/workflows/native-part-publish.yml | runtime-windows | Prepare approved native runtime input":
    "the approved Windows input the signed runtime is built from",
  ".github/workflows/native-part-publish.yml | runtime-windows-sign | actions/download-artifact native-runtime-unsigned-pe-${{ github.run_id }}-${{ github.run_attempt }}":
    "the unsigned PE files it signs",
  ".github/workflows/native-part-publish.yml | runtime-windows | actions/download-artifact native-runtime-signed-pe-${{ github.run_id }}-${{ github.run_attempt }}":
    "the signed PE files the runtime's manifest is written over",
  ".github/workflows/native-input-build.yml | windows | actions/download-artifact native-windows-pgvector":
    "the pgvector the Windows input is built with",
  ".github/workflows/native-live.yml | proof | Prepare approved native runtime input":
    "the approved native input the live proof's runtime is built from",
  ".github/workflows/native-part-publish.yml | sign | actions/download-artifact native-runtime-${{ inputs.host_target }}-${{ github.run_id }}-${{ github.run_attempt }}":
    "the signed, notarized runtime archive it signs a descriptor for",
  ".github/workflows/native-part-publish.yml | sign | actions/download-artifact guest-image-${{ env.GUEST_ARCH }}":
    "the pinned guest image it signs a descriptor for",
  ".github/workflows/native-part-publish.yml | guest-test | actions/download-artifact guest-image-${{ env.GUEST_ARCH }}":
    "the guest image it tests against the last published server before it is signed",
  ".github/workflows/native-part-publish.yml | publish | actions/download-artifact native-${{ inputs.part }}-${{ inputs.host_target }}-${{ inputs.channel }}-${{ inputs.sequence }}":
    "the signed part and descriptors it publishes",
  ".github/workflows/native-part-publish.yml | desktop-feed | Download the native signing run's updater archive":
    "the native Desktop's updater archive the feed names",
  ".github/workflows/native-part-publish.yml | publish-desktop | actions/download-artifact native-desktop-${{ inputs.host_target }}-${{ inputs.desktop_version }}":
    "the updater archive and feed it publishes",
  ".github/workflows/desktop-signing.yml | sign-update | actions/download-artifact openbot-windows-signed-${{ github.run_id }}-${{ github.run_attempt }}":
    "the signed installers the update is signed from",
  ".github/workflows/release-signing.yml | attach-native | actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333":
    "the signed native builds the release attaches",
  ".github/workflows/publish-release.yml | signed-installers | Find the signing run of this tree at the cut":
    "which signing run's installers the release attaches, or that it is signed from its tag",
  ".github/workflows/publish-release.yml | signed-installers | actions/download-artifact ${{ steps.cut.outputs.mac_arm64 }}":
    "the signed Apple silicon installer the release attaches",
  ".github/workflows/publish-release.yml | signed-installers | actions/download-artifact ${{ steps.cut.outputs.mac_x64 }}":
    "the signed Intel installer the release attaches",
  ".github/workflows/publish-release.yml | signed-installers | actions/download-artifact ${{ steps.cut.outputs.windows }}":
    "the signed Windows installer the release attaches",
  ".github/workflows/publish-release.yml | signed-installers | actions/download-artifact ${{ steps.cut.outputs.updater }}":
    "the Windows installer's updater signature the release attaches",
  ".github/workflows/desktop-signing.yml | publish | actions/download-artifact ${{ needs.sign.outputs.artifact }}":
    "the signed installers it publishes",
  ".github/workflows/desktop-signing.yml | publish | actions/download-artifact ${{ needs.sign-update.outputs.artifact }}":
    "the signed update it publishes",
  ".github/workflows/images.yml | component-manifests | actions/download-artifact digest-${{ matrix.image }}-amd64":
    "a built image's digest, which the manifest is assembled from",
  ".github/workflows/images.yml | component-manifests | actions/download-artifact digest-${{ matrix.image }}-arm64":
    "a built image's digest, which the manifest is assembled from",
  ".github/workflows/images.yml | manifest | actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333":
    "the built images' digests, which the manifest is assembled from",
  ".github/workflows/publish-release.yml | github-release | actions/download-artifact ${{ needs.images.outputs.manifest-artifact }}":
    "the image manifest the release publishes",
  ".github/workflows/publish-release.yml | github-release | actions/download-artifact desktop-images-${{ github.run_id }}":
    "the installers the release publishes",
  ".github/workflows/publish-release.yml | image-list | actions/download-artifact ${{ needs.images.outputs.manifest-artifact }}":
    "the image manifest the image list is written from",
  ".github/workflows/publish-release.yml | installers | actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333":
    "the installers the release attaches",
  ".github/workflows/security-floor.yml | publish | actions/download-artifact security-floor":
    "the signed floor it publishes",
  ".github/workflows/upstream-upgrade.yml | publish | actions/download-artifact upstream-bundle-${{ github.run_id }}":
    "the integration it proposes",
  ".github/workflows/ci.yml | budget | bun scripts/ci-budget.ts":
    "the CI budget's gate: a pull request that costs more than its budget fails here",
  ".github/workflows/date-bomb.yml | tests | actions/upload-artifact date-bomb-${{ matrix.when.id }}-tests-${{ matrix.shard }}":
    "the leg's result, which the date-bomb issue is written from: a leg without one keeps the night red",
  ".github/workflows/date-bomb.yml | others | actions/upload-artifact date-bomb-${{ matrix.days }}-others":
    "the legs' results, which the date-bomb issue is written from: a leg without one keeps the night red",
  ".github/workflows/date-bomb.yml | browser | actions/upload-artifact date-bomb-${{ matrix.days }}-browser-${{ matrix.shard }}":
    "the leg's result, which the date-bomb issue is written from: a leg without one keeps the night red",
  ".github/workflows/date-bomb.yml | issue | actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333":
    "the legs' results the date-bomb issue is written from",
  ".github/workflows/timings-refresh.yml | refresh | Take the records from main's newest run that ran every shard":
    "the timing records the refresh pull request is made of",
};

const steps = allSteps();

describe("a diagnostic step never fails its job", () => {
  test("every step marked diagnostic has continue-on-error and runs through the helper", () => {
    const marked = steps.filter(({ step }) => diagnostic(step));
    // The rule holds something: a read back of the run's artifacts, and evidence uploads.
    expect(marked.map(({ key }) => key)).toContain(
      ".github/workflows/internal-build.yml | summary | Link the installers",
    );
    expect(marked.length).toBeGreaterThanOrEqual(4);
    const problems: string[] = [];
    for (const { key, step } of marked) {
      if (step["continue-on-error"] !== true)
        problems.push(`${key}: no continue-on-error: true`);
      if (step.run !== undefined) {
        if (!step.run.includes("scripts/ci-diagnostic.sh"))
          problems.push(
            `${key}: does not run through scripts/ci-diagnostic.sh`,
          );
        if (/::error/.test(step.run)) problems.push(`${key}: prints ::error`);
        if (/\bexit\s+(?:[1-9]|"?\$)/.test(step.run))
          problems.push(`${key}: exits non-zero`);
      }
    }
    expect(problems).toEqual([]);
  });

  test("every step that reads the run's artifacts or telemetry is diagnostic or named as required", () => {
    const unclassified = steps
      .filter(({ step }) => !diagnostic(step) && reads(step))
      .filter(({ key }) => !(key in REQUIRED))
      .map(({ key, step }) => `${key}: ${reads(step)}`);
    expect(unclassified).toEqual([]);
    // A required entry that no longer exists is dropped, so the list stays the real one.
    const keys = new Set(steps.map(({ key }) => key));
    expect(Object.keys(REQUIRED).filter((key) => !keys.has(key))).toEqual([]);
  });

  test("a new reader added without the rule is caught", () => {
    const added: Step[] = [
      {
        uses: "actions/upload-artifact@x",
        if: "always()",
        with: { name: "logs" },
      },
      { uses: "actions/download-artifact@x" },
      { name: "check", run: "node runner-samples.mjs check x" },
      { name: "list", run: 'gh api "repos/o/r/actions/runs/$RUN/artifacts"' },
    ];
    for (const step of added) {
      expect(reads(step)).toBeDefined();
      expect(diagnostic(step)).toBe(false);
    }
    // An upload only on a failure cannot turn a passing job red.
    expect(
      reads({ uses: "actions/upload-artifact@x", if: "failure()" }),
    ).toBeUndefined();
  });
});

describe("scripts/ci-diagnostic.sh", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0))
      rmSync(dir, { recursive: true, force: true });
  });

  /** Each wait between half its doubling ceiling and all of it (equal jitter). */
  function expectJittered(waits: number[], ceilings: number[]) {
    expect(waits).toHaveLength(ceilings.length);
    waits.forEach((wait, index) => {
      const ceiling = ceilings[index] as number;
      expect(wait).toBeGreaterThanOrEqual(Math.floor(ceiling / 2));
      expect(wait).toBeLessThanOrEqual(ceiling);
    });
  }

  /** A fake artifact read that answers 404 `fails` times, then 200 (fails < 0: 404 for ever). */
  async function run(fails: number, args: string[]) {
    const dir = mkdtempSync(join(tmpdir(), "ci-diagnostic-"));
    dirs.push(dir);
    const bin = join(dir, "bin");
    const tool = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    mkdirSync(bin);
    // Records each wait instead of waiting.
    tool("sleep", `echo "$1" >> "${dir}/waits"`);
    tool(
      "read-artifact",
      `n=$(cat "${dir}/count" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "${dir}/count"
if [ ${fails} -lt 0 ] || [ "$n" -le ${fails} ]; then
  echo "::error title=Runner samples::Failed to GetSignedArtifactURL: Received non-retryable error: Failed request: (404) Not Found: artifact not found"
  exit 1
fi
echo "::notice::read back, 200"`,
    );
    const summary = join(dir, "summary.md");
    const proc = Bun.spawn(["bash", HELPER, ...args, "read-artifact"], {
      env: {
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        GITHUB_STEP_SUMMARY: summary,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const read = (file: string) =>
      existsSync(join(dir, file)) ? readFileSync(join(dir, file), "utf8") : "";
    return {
      code,
      output: stdout + stderr,
      calls: Number(read("count").trim()),
      waits: read("waits").trim().split("\n").filter(Boolean).map(Number),
      summary: read("summary.md"),
    };
  }

  test("a read back that answers 404 twice, then 200, succeeds on the third try", async () => {
    const result = await run(2, [
      "--tries",
      "5",
      "--within",
      "120",
      "Runner samples",
      "--",
    ]);
    expect(result.code).toBe(0);
    expect(result.calls).toBe(3);
    expectJittered(result.waits, [2, 4]);
    expect(result.output).toContain("::notice::read back, 200");
    // The failed tries' errors are shown as warnings, so a passing run carries no error annotation.
    expect(result.output).not.toMatch(/^::error/m);
    expect(result.output).toMatch(
      /^::warning title=Runner samples::Failed to GetSignedArtifactURL/m,
    );
    expect(result.summary).toBe("");
  });

  test("a read back that answers 404 for ever warns, writes the summary line, and exits 0", async () => {
    const result = await run(-1, [
      "--tries",
      "5",
      "--within",
      "120",
      "Runner samples",
      "--",
    ]);
    expect(result.code).toBe(0);
    expect(result.calls).toBe(5);
    expectJittered(result.waits, [2, 4, 8, 16]);
    expect(result.output).not.toMatch(/^::error/m);
    expect(result.output).toMatch(
      /^::warning title=Runner samples \(diagnostic\)::/m,
    );
    expect(result.summary).toContain("Diagnostic warning, Runner samples");
  });

  test("the waits are drawn at random, so jobs that failed together do not ask again together", async () => {
    const args = ["--tries", "5", "--within", "120", "Runner samples", "--"];
    const runs = await Promise.all([1, 2, 3, 4].map(() => run(-1, args)));
    // Four runs of four waits each, all the same, is about one in 270 cubed when drawn at random.
    expect(
      new Set(runs.map((each) => each.waits.join(","))).size,
    ).toBeGreaterThan(1);
  });

  test("a single try that fails warns and exits 0", async () => {
    const result = await run(-1, ["Main's test timings", "--"]);
    expect(result.code).toBe(0);
    expect(result.calls).toBe(1);
    expect(result.waits).toEqual([]);
    expect(result.summary).toContain("Diagnostic warning, Main's test timings");
  });
});
