/**
 * A stable release's Desktop installers are signed at the cut, in one run, with one approval, and
 * the publish only attaches them.
 *
 * GitHub asks for a job's approval once the jobs it needs have finished, and a review approves the
 * jobs waiting at that moment (1.2.17 and 1.2.18 each took three reviews: the Mac builds, the
 * Windows build, and the Windows updater signature once that build was done). So every job in the
 * signing run that waits for an approval must need no other job: they then all wait from the start,
 * together, and one review approves them all. Plain reads of the workflow files, run on every pull
 * request that touches them.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");

type Step = {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
};
type Job = {
  name?: string;
  if?: string;
  needs?: string | string[];
  uses?: string;
  with?: Record<string, unknown>;
  environment?: string | { name: string };
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  env?: Record<string, string>;
  concurrency?: { group?: string; "cancel-in-progress"?: boolean };
  steps?: Step[];
};
type Workflow = {
  on: Record<
    string,
    {
      inputs?: Record<
        string,
        {
          description?: string;
          type?: string;
          default?: unknown;
          required?: boolean;
        }
      >;
    } | null
  >;
  jobs: Record<string, Job>;
};
const workflow = (name: string) =>
  Bun.YAML.parse(
    readFileSync(join(root, ".github/workflows", name), "utf8"),
  ) as Workflow;
const needs = (job: Job) => [job.needs ?? []].flat();
const environment = (job: Job) =>
  typeof job.environment === "string" ? job.environment : job.environment?.name;
const expression = (body: string) => `\${{ ${body} }}`;
/** A condition or a command on one line, its shell line continuations joined. */
const oneLine = (text: string | undefined) =>
  (text ?? "").replace(/\\\n/g, " ").replace(/\s+/g, " ");

/** Every job a run of this workflow runs, with the workflows it calls expanded, by path. */
function jobsOf(name: string, prefix = ""): [string, Job][] {
  return Object.entries(workflow(name).jobs).flatMap(([id, job]) => {
    const called = /^\$\/\.github\/workflows\/(.+)$/.exec(job.uses ?? "");
    return called?.[1]
      ? jobsOf(called[1], `${prefix}${id}/`)
      : [[`${prefix}${id}`, job] as [string, Job]];
  });
}

test("every job of the release's signing run that waits for an approval waits from the start, so one review approves them all", () => {
  const gated = jobsOf("release-signing.yml").filter(([, job]) =>
    environment(job),
  );
  // The Mac builds, the Windows build, and the Windows updater signature, each in the environment
  // that holds its keys; and the same for the native run (`native`), which is a run of its own.
  expect(gated.map(([id, job]) => `${id} ${environment(job)}`).sort()).toEqual([
    "mac-native/sign macos-signing",
    "mac/sign macos-signing",
    "windows-native/sign windows-signing",
    "windows-native/sign-update macos-signing",
    "windows/sign windows-signing",
    "windows/sign-update macos-signing",
  ]);
  for (const [id, job] of gated) {
    expect({ id, needs: needs(job) }).toEqual({ id, needs: [] });
  }
  // The stock calls wait for nothing either. The native calls both wait for the one guest test, so
  // all their approvals are still asked for at one moment, together.
  for (const id of ["mac", "windows"]) {
    expect(needs(workflow("release-signing.yml").jobs[id] as Job)).toEqual([]);
  }
  for (const id of ["mac-native", "windows-native"]) {
    expect(needs(workflow("release-signing.yml").jobs[id] as Job)).toEqual([
      "guest",
    ]);
  }
});

// The test is the gate: the native Desktop is signed only once the guest it ships, exactly the one
// guest-image/pinned.json pins, passed against this release's server. Red, skipped or cancelled,
// the native calls are skipped; and each signing job checks again inside itself, so a signing run
// that never ran the test (a direct dispatch) fails rather than signs.
test("the native Desktop is signed only after the pinned guest passed against the release's server", () => {
  const signing = workflow("release-signing.yml");
  const guest = signing.jobs.guest as Job;
  expect(guest.uses).toBe("$/.github/workflows/release-guest-test.yml");
  expect(guest.if).toBe("inputs.native == true");
  expect(needs(guest)).toEqual(["native-ref"]);
  expect(guest.with).toEqual({
    version: expression("inputs.version"),
    images: expression("inputs.images"),
  });
  expect(guest.permissions).toEqual({ contents: "read" });
  for (const id of ["mac-native", "windows-native"]) {
    expect(oneLine(signing.jobs[id]?.if), id).toContain(
      "needs.guest.result == 'success'",
    );
  }
  const test = workflow("release-guest-test.yml").jobs.test as Job & {
    strategy?: { matrix?: { include?: { arch: string }[] } };
  };
  expect(test.name).toBe(
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression, unexpanded.
    "Release guest against its server (${{ matrix.arch }})",
  );
  expect(test.strategy?.matrix?.include?.map((entry) => entry.arch)).toEqual([
    "arm64",
    "amd64",
  ]);
  expect(environment(test)).toBeUndefined();
  const run = oneLine(test.steps?.at(-1)?.run);
  expect(run).toContain(
    'ruby desktop/native-vnext/guest-image/release-guest-test.rb --arch "$ARCH" --server "$VERSION" --images "$RUNNER_TEMP/container-images.json"',
  );
  expect(run).not.toContain("--image ");
  expect(test.env?.VERSION).toBe(expression("inputs.version"));
});

test("the signing run signs the release PR's branch, and attaches nothing", () => {
  const signing = workflow("release-signing.yml");
  expect(Object.keys(signing.on)).toEqual(["workflow_dispatch"]);
  for (const [id, mode] of [
    ["mac", "developer-id"],
    ["windows", "keyvault"],
  ] as const) {
    const job = signing.jobs[id] as Job;
    expect(job.with).toEqual({ "signing-mode": mode });
    expect(oneLine(job.if)).toContain(
      "github.ref == format('refs/heads/release/publish/{0}', inputs.version)",
    );
  }
  // No release-tag, so the called attach jobs are skipped: there is no release yet.
  for (const name of ["desktop-macos-signing.yml", "desktop-signing.yml"]) {
    const publish = workflow(name).jobs.publish as Job;
    expect(oneLine(publish.if)).toContain("inputs.release-tag != ''");
    expect(
      workflow(name).on.workflow_call?.inputs?.["signing-mode"]?.type,
    ).toBe("string");
  }
});

// The native Self-Contained Desktop is signed in a run of its own, on the draft release's tag: it
// compiles in that release's container-images.json, which does not exist at the cut. A run at the
// cut signs nothing native and a native run signs nothing stock.
test("the native Desktop is signed only from the release's tag, in a run that signs nothing stock", () => {
  const signing = workflow("release-signing.yml");
  const inputs = signing.on.workflow_dispatch?.inputs ?? {};
  expect(inputs.native).toEqual({
    description: expect.any(String),
    type: "boolean",
    default: false,
    required: false,
  });
  for (const id of ["ref", "mac", "windows"]) {
    expect(oneLine(signing.jobs[id]?.if), id).toContain(
      "inputs.native != true",
    );
  }
  for (const [id, called, mode] of [
    ["mac-native", "desktop-macos-signing.yml", "developer-id"],
    ["windows-native", "desktop-signing.yml", "keyvault"],
  ] as const) {
    const job = signing.jobs[id] as Job;
    expect(job.uses).toBe(`$/.github/workflows/${called}`);
    expect(job.with).toEqual({
      "signing-mode": mode,
      native: true,
      "release-tag": expression("inputs.version"),
      images: expression("inputs.images"),
    });
    const condition = oneLine(job.if);
    expect(condition).toContain("inputs.native == true");
    expect(condition).toContain(
      "github.ref == format('refs/tags/{0}', inputs.version)",
    );
    expect(condition).toContain("!contains(inputs.version, '-')");
    // The same secrets as the stock call, by name, and nothing more.
    const stock = signing.jobs[id.replace("-native", "")] as Job & {
      secrets?: Record<string, string>;
    };
    expect((job as typeof stock).secrets).toEqual(stock.secrets);
    expect(job.permissions).toEqual(stock.permissions);
  }
  const ref = signing.jobs["native-ref"] as Job;
  expect(ref.if).toBe("inputs.native == true");
  expect(ref.permissions).toEqual({});
  expect(ref.steps?.[0]?.run).toContain('"refs/tags/$VERSION"');
  // A native Mac run builds the Apple silicon app alone.
  const matrix = (
    workflow("desktop-macos-signing.yml").jobs.sign as Job & {
      strategy?: { matrix?: { exclude?: string } };
    }
  ).strategy?.matrix;
  expect(matrix?.exclude).toContain("inputs.native == true");
  expect(matrix?.exclude).toContain('"target":"darwin-x86_64"');
});

// A draft is hidden from the read-only tokens of the guest test and the signing jobs, and stays so:
// they are handed its image list, and each checks it before it uses it.
test("the guest test and both native builds use the draft's image list only once it is checked", () => {
  const check = "bun scripts/release-images-input.ts";
  for (const [file, id, use] of [
    ["desktop-macos-signing.yml", "sign", "Build, sign and notarize"],
    ["desktop-signing.yml", "sign", "Build and sign"],
  ] as const) {
    const called = workflow(file);
    const job = called.jobs[id] as Job;
    const steps = job.steps ?? [];
    const checked = steps.findIndex((step) => step.run?.startsWith(check));
    const build = steps.findIndex((step) => step.name === use);
    expect(checked, file).toBeGreaterThan(-1);
    expect(build, file).toBeGreaterThan(checked);
    expect(steps[checked]?.id, file).toBe("images");
    expect(steps[checked]?.if, file).toBe(
      "steps.native.outputs.release == 'true'",
    );
    expect(steps[checked]?.run, file).toBe(
      `${check} "$RELEASE_TAG" "$GITHUB_SHA" "$RUNNER_TEMP/release-images"`,
    );
    expect(steps[checked]?.env?.RELEASE_IMAGES, file).toBe(
      expression("inputs.images"),
    );
    expect(steps[build]?.env?.OPENBOT_RELEASE_IMAGES, file).toBe(
      expression("steps.images.outputs.file"),
    );
    expect(called.on.workflow_call?.inputs?.images?.type, file).toBe(
      "string",
    );
    expect(job.permissions?.contents, file).toBe("read");
  }
  const guest = workflow("release-guest-test.yml").jobs.test as Job;
  const images = guest.steps?.find(
    (step) => step.name === "The server's images",
  );
  expect(images?.env?.RELEASE_IMAGES).toBe(expression("inputs.images"));
  expect(images?.run).toContain(
    `${check} "$VERSION" "$GITHUB_SHA" "$RUNNER_TEMP"`,
  );
  expect(guest.permissions).toEqual({ contents: "read" });
});

// All or nothing: one job attaches both native builds, and only when both were signed. It asks for
// no approval of its own, starts nothing, and publishes nothing.
test("both native builds are attached by one job, or neither is", () => {
  const job = workflow("release-signing.yml").jobs["attach-native"] as Job;
  expect(needs(job)).toEqual(["mac-native", "windows-native"]);
  expect(oneLine(job.if)).toBe(
    "inputs.native == true && needs.mac-native.result == 'success' && needs.windows-native.result == 'success'",
  );
  expect(environment(job)).toBeUndefined();
  expect(job.permissions).toEqual({ contents: "write", actions: "read" });
  expect(job.concurrency).toEqual({
    group: `release-attach-${expression("inputs.version")}`,
    "cancel-in-progress": false,
  });
  const steps = job.steps ?? [];
  expect(steps[0]?.uses).toBe("$/.github/actions/main-green");
  for (const script of [
    "desktop/scripts/publish-signed-windows.sh",
    "desktop/scripts/publish-signed-mac.sh",
  ])
    expect(
      steps.filter((step) => step.run === script),
      script,
    ).toHaveLength(1);
  expect(JSON.stringify(job)).not.toContain("MAKE_LATEST");
});

test("nothing signed is attached before its regressions passed", () => {
  for (const name of ["desktop-macos-signing.yml", "desktop-signing.yml"]) {
    const publish = workflow(name).jobs.publish as Job;
    expect(needs(publish)).toEqual(
      expect.arrayContaining(["reuse", "checks", "sign"]),
    );
    expect(oneLine(publish.if)).toContain(
      "(needs.checks.result == 'success' || (needs.checks.result == 'skipped' && needs.reuse.outputs.passed == 'true'))",
    );
  }
});

test("the updater signature waits for the Windows build it signs, inside the job", () => {
  const update = workflow("desktop-signing.yml").jobs["sign-update"] as Job;
  const steps = update.steps ?? [];
  const wait = steps.findIndex(
    (step) =>
      step.run ===
      'bash scripts/wait-for-job.sh "Sign and verify app and NSIS installer"',
  );
  const download = steps.findIndex((step) =>
    step.uses?.startsWith("actions/download-artifact@"),
  );
  expect(wait).toBeGreaterThan(-1);
  expect(download).toBeGreaterThan(wait);
  // The name `sign` gives its artifact.
  expect(steps[download]?.with?.name).toBe(
    workflow("desktop-signing.yml").jobs.sign?.outputs?.artifact,
  );
  expect(update.permissions).toEqual({ contents: "read", actions: "read" });
  // It signs for a release's tag, or a release signed at its cut.
  expect(oneLine(update.if)).toContain(
    "(inputs.release-tag != '' || startsWith(github.ref, 'refs/heads/release/publish/v'))",
  );
});

test("Create release PR starts signing a stable release as soon as its PR is open", () => {
  const steps = workflow("release.yml").jobs.create?.steps ?? [];
  const names = steps.map((step) => step.name);
  const open = names.indexOf("Open the release PR");
  const sign = names.indexOf("Start signing the release");
  expect(open).toBeGreaterThan(-1);
  // Right after the PR opens, before anything that can fail on its own (the freeze).
  expect(sign).toBe(open + 1);
  const step = steps[sign] as Step;
  expect(step.if).toBe("!inputs.dry_run && inputs.kind == 'stable'");
  expect(oneLine(step.run)).toContain(
    'bash scripts/gh.sh workflow run release-signing.yml -R "$GITHUB_REPOSITORY" --ref "release/publish/$VERSION" -f version="$VERSION"',
  );
  expect(step.env?.VERSION).toBe(
    `v${expression("steps.prepare.outputs.version")}`,
  );
});

test("the publish attaches what was signed at the cut, and signs from the tag only when nothing was", () => {
  const publish = workflow("publish-release.yml");
  const job = publish.jobs["signed-installers"] as Job;
  expect(needs(job)).toEqual(["metadata", "verify", "github-release"]);
  expect(job.concurrency).toEqual({
    group: `release-attach-${expression("needs.metadata.outputs.version")}`,
    "cancel-in-progress": false,
  });
  const steps = job.steps ?? [];
  const cut = steps.find((step) => step.id === "cut");
  expect(cut?.run).toBe(
    'bun scripts/release-signed-at-cut.ts "$VERSION" "$GITHUB_SHA"',
  );
  // The native builds, for a release that carries them, started with the draft's own image list. The
  // regular Windows installer is then neither signed nor attached.
  const regular = " && steps.app.outputs.app == 'regular'";
  expect(steps.find((step) => step.id === "app")?.run).toContain(
    'bash scripts/release-app.sh "$VERSION"',
  );
  const native = steps.find(
    (step) => step.name === "Start signing the native builds",
  );
  expect(native?.if).toBe("steps.app.outputs.app == 'native'");
  expect(oneLine(native?.run)).toContain(
    'workflow run release-signing.yml -R "$GITHUB_REPOSITORY" --ref "$VERSION" -f version="$VERSION" -f native=true -f images="$(base64 < "$RUNNER_TEMP/container-images.json"',
  );
  for (const [name, workflowFile, only] of [
    ["Start signing the Mac build", "desktop-macos-signing.yml", ""],
    ["Start signing the Windows build", "desktop-signing.yml", regular],
  ] as const) {
    const step = steps.find((each) => each.name === name);
    expect(step?.if).toBe(`steps.cut.outputs.run == ''${only}`);
    expect(oneLine(step?.run)).toContain(
      `workflow run ${workflowFile} -R "$GITHUB_REPOSITORY" --ref "$VERSION"`,
    );
    expect(step?.run).toContain('-f make-latest="$BECOMES_LATEST"');
  }
  expect(job.env?.BECOMES_LATEST).toBe(
    expression("needs.verify.outputs.becomes_latest"),
  );
  // Attached by the same scripts the signing runs attach with, after the build is checked to be
  // this release from the commit that was signed.
  const verify = steps.findIndex(
    (step) =>
      step.name ===
      "The signed builds are this release, from the commit signed at the cut",
  );
  const windows = steps.findIndex(
    (step) => step.run === "desktop/scripts/publish-signed-windows.sh",
  );
  const mac = steps.findIndex(
    (step) => step.run === "desktop/scripts/publish-signed-mac.sh",
  );
  expect(verify).toBeGreaterThan(-1);
  expect(windows).toBeGreaterThan(verify);
  expect(mac).toBeGreaterThan(windows);
  for (const at of [verify, mac]) {
    expect(steps[at]?.if).toBe("steps.cut.outputs.run != ''");
  }
  expect(steps[windows]?.if).toBe(`steps.cut.outputs.run != ''${regular}`);
  for (const at of [windows, mac]) {
    expect(steps[at]?.env?.MAKE_LATEST).toBe(
      expression("needs.verify.outputs.becomes_latest"),
    );
  }
  // Nothing else in the publish starts a signing run.
  for (const [id, other] of Object.entries(publish.jobs)) {
    if (id === "signed-installers") continue;
    expect(JSON.stringify(other)).not.toMatch(/desktop-(macos-)?signing\.yml/);
  }
});

test("a release PR branch's build is a release build only for the version package.json carries", async () => {
  const kind = async (env: Record<string, string>) => {
    const proc = Bun.spawn(
      ["bash", join(root, "scripts/release-build-kind.sh")],
      {
        cwd: root,
        env: { PATH: process.env.PATH ?? "", ...env },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [out, code] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    return { out: out.trim(), code };
  };
  const version = (
    JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      version: string;
    }
  ).version;
  expect(
    await kind({ GITHUB_REF_TYPE: "tag", GITHUB_REF: `refs/tags/v${version}` }),
  ).toEqual({
    out: "release",
    code: 0,
  });
  expect(
    await kind({
      GITHUB_REF_TYPE: "branch",
      GITHUB_REF: `refs/heads/release/publish/v${version}`,
    }),
  ).toEqual({ out: "release", code: 0 });
  // Another version's branch would ship an installer that names the wrong release.
  expect(
    (
      await kind({
        GITHUB_REF_TYPE: "branch",
        GITHUB_REF: "refs/heads/release/publish/v0.0.1",
      })
    ).code,
  ).toBe(1);
  // A candidate's branch, main and a pull request are internal builds.
  for (const ref of [
    `refs/heads/release/publish/v${version}-rc.1`,
    "refs/heads/main",
    "refs/pull/3540/merge",
  ]) {
    expect(await kind({ GITHUB_REF_TYPE: "branch", GITHUB_REF: ref })).toEqual({
      out: "internal",
      code: 0,
    });
  }
});
