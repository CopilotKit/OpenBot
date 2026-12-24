/**
 * How the signing workflows hand a stable release to Latest. It becomes Latest in whichever signing
 * run, Mac or Windows, attaches the last signed installer, so no download link under
 * `releases/latest/download` ever serves an unsigned one. The scripts behind this run against a
 * pretend `gh` in publish-signed-mac.test.ts, publish-signed-windows.test.ts and
 * scripts/release-latest.test.ts; this checks the workflows call them with the decision.
 *
 * Plain file reads only, so it runs on the Windows signing runner as well as the Mac one (the one
 * script it runs, install-minisign.sh, is left out on Windows).
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import {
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

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const root = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

type Step = {
  name?: string;
  id?: string;
  if?: string;
  shell?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
};
type Workflow = {
  on: { workflow_dispatch?: { inputs?: Record<string, { type?: string }> } };
  jobs: Record<
    string,
    {
      if?: string;
      "runs-on"?: string;
      strategy?: { matrix?: unknown };
      needs?: string | string[];
      environment?: string;
      permissions?: Record<string, string>;
      outputs?: Record<string, string>;
      env?: Record<string, string>;
      steps?: Step[];
      concurrency?: { group?: string; "cancel-in-progress"?: boolean };
    }
  >;
};
const workflow = (path: string) => Bun.YAML.parse(read(path)) as Workflow;
/** A workflow expression, as the YAML holds it. */
const expression = (body: string) => `\${{ ${body} }}`;

test("the publish workflow hands the Latest decision to both signing runs, or to its own attach", () => {
  const job = workflow(".github/workflows/publish-release.yml").jobs[
    "signed-installers"
  ];
  expect(job?.env?.BECOMES_LATEST).toBe(
    expression("needs.verify.outputs.becomes_latest"),
  );
  for (const name of [
    "Start signing the Mac build",
    "Start signing the Windows build",
  ]) {
    const step = job?.steps?.find((candidate) => candidate.name === name);
    expect(step?.run).toContain('-f make-latest="$BECOMES_LATEST"');
  }
  // Installers signed at the cut are attached by the same scripts, with the same decision.
  for (const script of [
    "desktop/scripts/publish-signed-windows.sh",
    "desktop/scripts/publish-signed-mac.sh",
  ]) {
    const step = job?.steps?.find((candidate) => candidate.run === script);
    expect(step?.env?.MAKE_LATEST).toBe(
      expression("needs.verify.outputs.becomes_latest"),
    );
  }
});

test("Windows signing takes the decision and can make the release Latest", () => {
  const windows = workflow(".github/workflows/desktop-signing.yml");
  expect(windows.on.workflow_dispatch?.inputs?.["make-latest"]?.type).toBe(
    "boolean",
  );
  expect(windows.jobs.publish?.env?.MAKE_LATEST).toBe(
    expression("inputs.make-latest"),
  );
  expect(read("desktop/scripts/publish-signed-windows.sh")).toContain(
    '"$root/scripts/release-make-latest.sh"',
  );
});

test("Mac signing makes the release Latest through the same script", () => {
  const mac = workflow(".github/workflows/desktop-macos-signing.yml");
  expect(mac.jobs.publish?.env?.MAKE_LATEST).toBe(
    expression("inputs.make-latest"),
  );
  const script = read("desktop/scripts/publish-signed-mac.sh");
  expect(script).toContain('"$root/scripts/release-make-latest.sh"');
  expect(script).not.toContain("--latest");
});

// What release-make-latest.sh waits for: latest.json and every fixed name. On a stable release
// only the signing runs attach those, so their presence means each installer is signed.
test("a stable release waits for every signed installer, and the publish workflow attaches no fixed name for one", () => {
  const promote = read("scripts/release-make-latest.sh");
  expect(promote).toContain('release-download-names.sh" --all');
  expect(promote).toContain("latest.json");
  expect(read("scripts/release-attach-installers.sh")).toContain(
    'if [[ "$version" != *-* ]]; then',
  );
});

// The two attach jobs of one release run one after the other, so the second always sees what the
// first attached and makes the release Latest. Without the shared group they can both look before
// either has uploaded, and the release would stay not Latest.
test("the Mac and Windows attach jobs of one release never run at the same time", () => {
  for (const path of [
    ".github/workflows/desktop-macos-signing.yml",
    ".github/workflows/desktop-signing.yml",
  ]) {
    const publish = workflow(path).jobs.publish;
    expect(publish?.concurrency?.group).toBe(
      `release-attach-${expression("inputs.release-tag || github.ref_name")}`,
    );
    expect(publish?.concurrency?.["cancel-in-progress"]).toBe(false);
    expect(
      publish?.steps?.some((step) =>
        /publish-signed-(mac|windows)\.sh/.test(step.run ?? ""),
      ),
    ).toBe(true);
  }
});

// On Windows the updater installs the signed installer itself, and the updater key lives only in
// `macos-signing`. A job there signs the installer the signing job verified, and the attach job
// waits for it and lists the installer in latest.json.
test("Windows signing signs its installer for the updater with the Mac's key, then attaches and lists it", () => {
  const windows = workflow(".github/workflows/desktop-signing.yml");
  const sign = windows.jobs.sign;
  expect(sign?.outputs?.updater).toBe(
    expression("steps.build.outputs.updater"),
  );
  const build = sign?.steps?.find((step) => step.name === "Build and sign");
  expect(build?.id).toBe("build");
  expect(build?.run).toContain("src-tauri/tauri.windows-signing.conf.json");

  const update = windows.jobs["sign-update"];
  // It needs no job, so its approval is asked for with `sign`'s, and it waits for `sign` itself
  // (scripts/release-signing-approval.test.ts).
  expect(update?.needs).toBeUndefined();
  expect(update?.environment).toBe("macos-signing");
  expect(update?.permissions).toEqual({ contents: "read", actions: "read" });
  // Only a run that attaches to a release, or signs one at its cut.
  expect(update?.if).toContain("inputs.release-tag != ''");
  const steps = update?.steps ?? [];
  const download = steps.find((step) =>
    step.uses?.startsWith("actions/download-artifact@"),
  );
  // The bytes the signing job verified, Authenticode signature and all.
  expect(download?.with?.name).toBe(sign?.outputs?.artifact);
  // Only a build with the updater is signed for it.
  const signing = steps.find((step) =>
    step.run?.includes("desktop/scripts/sign-windows-update.sh"),
  );
  expect(signing?.if).toBe("steps.updater.outputs.signed == 'true'");
  expect(signing?.env?.TAURI_SIGNING_PRIVATE_KEY).toBe(
    expression("secrets.TAURI_SIGNING_PRIVATE_KEY"),
  );
  expect(signing?.env?.TAURI_SIGNING_PRIVATE_KEY_PASSWORD).toBe(
    expression("secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD"),
  );
  expect(steps.some((step) => step.run?.includes("minisign"))).toBe(true);
  // The key is in no other job of this workflow.
  for (const [name, job] of Object.entries(windows.jobs)) {
    if (name === "sign-update") continue;
    expect(JSON.stringify(job)).not.toContain("TAURI_SIGNING_PRIVATE_KEY");
  }

  const publish = windows.jobs.publish;
  expect(publish?.needs).toEqual(["reuse", "checks", "sign", "sign-update"]);
  // A pinned build's sign-update signs nothing, and it is still attached.
  expect(publish?.if).toContain("needs.sign-update.result == 'success'");
  expect(
    publish?.steps?.find(
      (step) =>
        step.with?.name === expression("needs.sign-update.outputs.artifact"),
    )?.if,
  ).toBe("needs.sign-update.outputs.signed == 'true'");
  expect(read("desktop/scripts/publish-signed-windows.sh")).toContain(
    '"$root/scripts/release-update-feed.sh" "windows-x86_64=$installer"',
  );
  expect(read("desktop/scripts/publish-signed-mac.sh")).toContain(
    '"$root/scripts/release-update-feed.sh"',
  );
});

// Latest waits for a feed that lists every platform, so no release is ever Latest with Windows apps
// left out of it.
test("a stable release becomes Latest only once its feed lists Mac and Windows", () => {
  expect(read("scripts/release-update-feed.sh")).toContain(
    "printf '%s\\n' darwin-aarch64 darwin-x86_64 windows-x86_64",
  );
  expect(read("scripts/release-make-latest.sh")).toContain(
    'release-update-feed.sh" --platforms',
  );
});

test("every release and internal build that bundles on Windows or Linux fetches Tauri's tools first", () => {
  // Tauri downloads NSIS, AppRun and linuxdeploy from GitHub the first time it bundles, once each
  // with no retry, and on 2026-11-08 a 504 there failed the desktop builds. prefetch-tauri-tools.sh
  // puts them where Tauri looks first; this holds every workflow that bundles to running it before
  // the build. The Mac bundler (app, dmg) downloads nothing, so a Mac-only job needs no fetch.
  const bundles = /tauri build|signed-build\.ts|build-shell-update\.ts/;
  const prefetch = "desktop/scripts/prefetch-tauri-tools.sh";
  const checked: string[] = [];
  const macOnly: string[] = [];
  for (const file of readdirSync(join(root, ".github/workflows"))) {
    if (!file.endsWith(".yml")) continue;
    const path = `.github/workflows/${file}`;
    for (const [id, job] of Object.entries(workflow(path).jobs)) {
      const steps = job.steps ?? [];
      const build = steps.findIndex((step) => bundles.test(step.run ?? ""));
      if (build < 0) continue;
      const runners = `${job["runs-on"] ?? ""} ${JSON.stringify(job.strategy?.matrix ?? {})}`;
      if (/macos/.test(runners) && !/windows|ubuntu|linux/i.test(runners)) {
        macOnly.push(`${file}:${id}`);
        continue;
      }
      checked.push(`${file}:${id}`);
      const fetch = steps.findIndex((step) => step.run?.includes(prefetch));
      expect({
        job: `${file}:${id}`,
        fetchesFirst: fetch >= 0 && fetch < build,
      }).toEqual({
        job: `${file}:${id}`,
        fetchesFirst: true,
      });
      const step = steps[fetch] as Step;
      // Bash on every runner: the script is bash, and a Windows job's default shell is PowerShell.
      expect(step.shell).toBe("bash");
      // The job's own read-only token, for the API the tools come through.
      expect(step.env?.GH_TOKEN).toBe(expression("github.token"));
      // A platform the script knows, named outright or taken from the job's matrix.
      const platform = step.run
        ?.slice(step.run.indexOf(prefetch) + prefetch.length)
        .trim();
      if (platform === '"$PLATFORM"') {
        expect(step.env?.PLATFORM).toMatch(
          /^\$\{\{ matrix\.platform(\.name)? \}\}$/,
        );
        expect(step.if).toContain("'windows'");
        expect(step.if).toContain("'linux'");
      } else {
        expect(platform).toBe("windows");
      }
    }
  }
  // The builds this exists for, so a renamed job or step cannot make the check pass by finding
  // nothing to check.
  expect(checked.sort()).toEqual([
    "desktop-build.yml:app",
    "desktop-shell-updates.yml:signed-artifacts",
    "desktop-signing.yml:sign",
  ]);
  expect(macOnly).toEqual(["desktop-macos-signing.yml:sign"]);
});

// Signed Mac builds build the 1Password helper (signed-build.ts), so the job installs Go beside Bun
// and Rust. Go comes from an action pinned to a commit, as every action here is, with no cache: this
// job builds from the tree and the lockfiles alone.
test("Mac signing installs Go 1.26 for the 1Password helper before it builds, pinned and uncached", () => {
  const steps =
    workflow(".github/workflows/desktop-macos-signing.yml").jobs.sign?.steps ??
    [];
  const go = steps.findIndex((step) =>
    step.uses?.startsWith("actions/setup-go@"),
  );
  const build = steps.findIndex(
    (step) => step.name === "Build, sign and notarize",
  );
  expect(go).toBeGreaterThan(-1);
  expect(build).toBeGreaterThan(go);
  const step = steps[go] as Step;
  expect(step.uses).toMatch(/^actions\/setup-go@[0-9a-f]{40}$/);
  expect(read(".github/workflows/desktop-macos-signing.yml")).toContain(
    `uses: ${step.uses} # v`,
  );
  expect(String(step.with?.["go-version"])).toMatch(/^1\.26\.\d+$/);
  expect(String(step.with?.cache)).toBe("false");
});

// The Developer ID certificate goes into a keychain and the notary key onto disk only after every
// step that runs package code (bun install, a package script, the export tools' pip), so none of
// that code runs while they are there.
test("the Mac signing jobs install packages and build first, then import the Developer ID certificate and notary key", () => {
  const jobs: [string, string][] = [
    [".github/workflows/desktop-macos-signing.yml", "sign"],
    [".github/workflows/native-part-publish.yml", "runtime-mac"],
  ];
  for (const [path, id] of jobs) {
    const steps = workflow(path).jobs[id]?.steps ?? [];
    const credentials = steps.flatMap((step, index) =>
      step.name ===
        "Import the Developer ID certificate into a temporary keychain" ||
      step.name === "Write the App Store Connect key"
        ? [index]
        : [],
    );
    const packages = steps.flatMap((step, index) =>
      /\bbun (install|run)\b|stage-native-export-tools\.rb/.test(step.run ?? "")
        ? [index]
        : [],
    );
    expect(credentials.length, `${path} ${id}`).toBe(2);
    expect(packages.length, `${path} ${id}`).toBeGreaterThan(0);
    expect(
      Math.min(...credentials),
      `${path} ${id}: the certificate and key come after the last package step`,
    ).toBeGreaterThan(Math.max(...packages));
  }
});

// Signed Windows builds build the 1Password helper too (signed-build.ts), so the job installs Go
// beside Bun and Rust, the same way as on the Mac: pinned to a commit, a 1.26 release, no cache.
// The Windows helper is built with CGO_ENABLED=0, so no C compiler is installed.
test("Windows signing installs Go 1.26 for the 1Password helper before it builds, pinned and uncached, and no C compiler", () => {
  const steps =
    workflow(".github/workflows/desktop-signing.yml").jobs.sign?.steps ?? [];
  const go = steps.findIndex((step) =>
    step.uses?.startsWith("actions/setup-go@"),
  );
  const build = steps.findIndex((step) => step.name === "Build and sign");
  expect(go).toBeGreaterThan(-1);
  expect(build).toBeGreaterThan(go);
  const step = steps[go] as Step;
  expect(step.uses).toMatch(/^actions\/setup-go@[0-9a-f]{40}$/);
  expect(read(".github/workflows/desktop-signing.yml")).toContain(
    `uses: ${step.uses} # v`,
  );
  expect(String(step.with?.["go-version"])).toMatch(/^1\.26\.\d+$/);
  expect(String(step.with?.cache)).toBe("false");
  // The same Go as the Mac's signed build.
  const mac = (
    workflow(".github/workflows/desktop-macos-signing.yml").jobs.sign?.steps ??
    []
  ).find((candidate) => candidate.uses?.startsWith("actions/setup-go@"));
  expect(step.uses).toBe(mac?.uses);
  expect(String(step.with?.["go-version"])).toBe(
    String(mac?.with?.["go-version"]),
  );
  for (const candidate of steps) {
    expect(`${candidate.uses ?? ""} ${candidate.run ?? ""}`).not.toMatch(
      /mingw|msys2|llvm|clang|gcc|zig/i,
    );
  }
});

// The installer a release first carries (desktop-build.yml) and the signed ones that replace it
// build the 1Password helper with one Go: the same action at the same commit, and the same release.
test("every workflow that builds the 1Password helper uses the same Go", () => {
  const setups = [
    ".github/workflows/desktop-build.yml",
    ".github/workflows/desktop-macos-signing.yml",
    ".github/workflows/desktop-signing.yml",
  ].flatMap((path) =>
    Object.values(workflow(path).jobs)
      .flatMap((job) => job.steps ?? [])
      .filter((step) => step.uses?.startsWith("actions/setup-go@"))
      .map((step) => ({
        path,
        uses: step.uses,
        version: String(step.with?.["go-version"]),
      })),
  );
  expect(setups.map(({ path }) => path)).toEqual([
    ".github/workflows/desktop-build.yml",
    ".github/workflows/desktop-macos-signing.yml",
    ".github/workflows/desktop-signing.yml",
  ]);
  const [first] = setups;
  expect(first?.version).toMatch(/^1\.26\.\d+$/);
  for (const setup of setups) {
    expect({ ...setup, path: first?.path }).toEqual({
      path: first?.path,
      uses: first?.uses,
      version: first?.version,
    });
  }
});

// signed-build.ts reads its signing settings from the job (signingFromEnv): a renamed variable on
// either side would build a helper that is signed ad hoc on a Mac, or not at all on Windows.
test("the signed builds hand signed-build.ts its signing settings", () => {
  const mac = workflow(
    ".github/workflows/desktop-macos-signing.yml",
  ).jobs.sign?.steps?.find((step) => step.name === "Build, sign and notarize");
  expect(mac?.run).toContain("desktop/scripts/signed-build.ts darwin");
  expect(mac?.env?.APPLE_SIGNING_IDENTITY).toBe(
    expression("secrets.APPLE_SIGNING_IDENTITY"),
  );
  const windows = workflow(
    ".github/workflows/desktop-signing.yml",
  ).jobs.sign?.steps?.find((step) => step.name === "Build and sign");
  expect(windows?.run).toContain("scripts/signed-build.ts win32");
  expect(windows?.env?.WINDOWS_SIGNING).toBe("keyvault");
});

// The native release gate (check-native-parts-release.rb; its own refusals are tested in
// check-native-parts-release.test.rb). A native build that a release would ship runs the gate on the
// policy the build compiles in, before it builds: a release build compiles in the committed stable
// policy and is gated against the repository's parts public key; the CI policy (`ci_no_keys`, no
// keys), a proof policy, a loopback origin or a channel with nothing published fails the run there.
// A native qualification build (no release) compiles in the CI policy and is not gated, and neither
// workflow attaches a native build.
test("a native build whose policy is the CI no-keys policy is not published: a release run is gated on it", () => {
  for (const [path, buildStep, ciPolicy, stablePolicy] of [
    [
      ".github/workflows/desktop-macos-signing.yml",
      "Build, sign and notarize",
      "desktop/src-tauri/native-parts-policy.ci.json",
      "desktop/src-tauri/native-parts-policy.stable.json",
    ],
    [
      ".github/workflows/desktop-signing.yml",
      "Build and sign",
      "desktop/src-tauri/native-parts-policy.windows.ci.json",
      "desktop/src-tauri/native-parts-policy.windows.stable.json",
    ],
  ] as const) {
    const jobs = workflow(path).jobs;
    const steps = jobs.sign?.steps ?? [];
    const named = steps.findIndex((step) => step.id === "native");
    const native = steps[named];
    // A release is what release-build-kind.sh calls one (a tag, a release PR's branch), or a run
    // that attaches to a release.
    expect(native?.run, path).toContain("bash scripts/release-build-kind.sh");
    expect(native?.run, path).toContain('echo "release=$release"');
    expect(native?.env?.RELEASE_TAG, path).toBe(
      expression("inputs.release-tag"),
    );
    const gated = steps.findIndex((step) =>
      (step.run ?? "").includes(
        "desktop/scripts/check-native-parts-release.rb",
      ),
    );
    const gate = steps[gated];
    expect(gate?.if, path).toBe("steps.native.outputs.release == 'true'");
    expect(gate?.shell ?? "bash", path).toBe("bash");
    expect(gate?.run?.trim(), path).toBe(
      'ruby desktop/scripts/check-native-parts-release.rb --policy "$POLICY" --expect-public-key "$RELEASE_KEY"',
    );
    expect(gate?.env?.POLICY, path).toBe(
      expression("steps.native.outputs.policy"),
    );
    // The key comes from the repository variable, never a secret or a literal; empty refuses.
    expect(gate?.env?.RELEASE_KEY, path).toBe(
      expression("vars.OPENBOT_NATIVE_PARTS_PUBLIC_KEY"),
    );
    // After the policy is named, before anything is built from it.
    const build = steps.findIndex((step) => step.name === buildStep);
    expect(named, path).toBeGreaterThanOrEqual(0);
    expect(gated, path).toBe(named + 1);
    expect(build, path).toBeGreaterThan(gated);
    // The recipe's Computer is the release's own, by the release check, before the build.
    const pinned = steps.findIndex((step) =>
      (step.run ?? "").includes("guest-image/check-release-pin.rb"),
    );
    expect(steps[pinned]?.if, path).toBe(
      "steps.native.outputs.release == 'true'",
    );
    expect(steps[pinned]?.run?.trim(), path).toBe(
      "ruby desktop/native-vnext/guest-image/check-release-pin.rb --branch-kind release",
    );
    expect(pinned, path).toBeGreaterThan(gated);
    expect(build, path).toBeGreaterThan(pinned);
    // The pinned guest of this build's architecture passed against the release's server in this
    // run, checked inside the job, before the build: a run without that job, or with it red or
    // skipped, fails here (wait-for-job.sh refuses anything but a success).
    const arch = path.includes("macos") ? "arm64" : "amd64";
    const tested = steps.findIndex((step) =>
      (step.run ?? "").includes("scripts/wait-for-job.sh"),
    );
    expect(steps[tested]?.if, path).toBe(
      "steps.native.outputs.release == 'true'",
    );
    expect(steps[tested]?.shell ?? "bash", path).toBe("bash");
    expect(steps[tested]?.run?.trim(), path).toBe(
      `bash scripts/wait-for-job.sh "Release guest against its server (${arch})"`,
    );
    expect(tested, path).toBeGreaterThan(pinned);
    expect(build, path).toBeGreaterThan(tested);
    expect(jobs.sign?.permissions?.actions, path).toBe("read");
    // A qualification build compiles in the CI policy, which the gate refuses; a release build
    // compiles in the committed stable one, chosen only inside the release branch of the step.
    const run = native?.run ?? "";
    expect(run, path).toContain(`policy="$PWD/${ciPolicy}"`);
    expect(run, path).toContain(`policy="$PWD/${stablePolicy}"`);
    expect(run.indexOf(`policy="$PWD/${stablePolicy}"`), path).toBeGreaterThan(
      run.indexOf("release=true"),
    );
    expect(run.indexOf("pin="), path).toBeGreaterThan(
      run.indexOf(`policy="$PWD/${stablePolicy}"`),
    );
    expect(JSON.parse(read(stablePolicy))).toMatchObject({ channel: "stable" });
    expect(JSON.parse(read(stablePolicy)).ci_no_keys, path).toBeUndefined();
    // On Windows the step runs in Git Bash, where $PWD is a POSIX path (/d/a/...). Bun, Cargo and
    // Ruby there are Windows programs and read /d/a/... as D:\d\a\..., which does not exist, so the
    // output the build reads must be a Windows path. A Mac's path is already one its tools read.
    const windowsPath = 'echo "policy=$(cygpath -w "$policy")"';
    if (path === ".github/workflows/desktop-signing.yml") {
      expect(native?.run, path).toContain(windowsPath);
      expect(native?.run, path).not.toContain('echo "policy=$policy"');
    } else {
      expect(native?.run, path).toContain('echo "policy=$policy"');
    }
    expect(JSON.parse(read(ciPolicy))).toMatchObject({
      ci_no_keys: true,
      keys: [],
    });
    // Nothing a native build makes is attached to a release.
    expect(jobs.publish?.if, path).toContain("inputs.native != true");
  }
});

// The helper's release tests need a Mac (codesign, cc, lipo) and are skipped elsewhere, so the Mac
// regression job must name them or they run nowhere.
test("the Mac regression job runs the 1Password helper's tests", () => {
  const steps = workflow(".github/workflows/desktop-macos-signing.yml").jobs
    .checks?.steps;
  const run =
    steps?.find((step) => step.name === "Signed release regressions")?.run ??
    "";
  for (const file of [
    "scripts/release-onepassword-helper.test.ts",
    "scripts/onepassword-helper.test.ts",
  ]) {
    expect(run.split(/\s+/)).toContain(file);
  }
});

/**
 * Whether GitHub's `paths` filter starts a run for a change to this file: the last pattern that
 * matches decides, a `!` pattern excluding and any other including.
 */
function watched(patterns: string[], path: string): boolean {
  let included = false;
  for (const pattern of patterns) {
    const negated = pattern.startsWith("!");
    if (new Bun.Glob(negated ? pattern.slice(1) : pattern).match(path)) {
      included = !negated;
    }
  }
  return included;
}

test("the Mac signing checks start for every desktop file they read, and not for the app's own source", () => {
  const mac = Bun.YAML.parse(
    read(".github/workflows/desktop-macos-signing.yml"),
  ) as {
    on: { pull_request: { paths: string[] }; push: { paths: string[] } };
  };
  const filters = {
    "Mac pull request": mac.on.pull_request.paths,
    "Mac push": mac.on.push.paths,
  };
  // Every desktop file the Mac checks job names in its steps (the updater's wiring among them), and
  // the update banner whose test it runs.
  const steps = workflow(".github/workflows/desktop-macos-signing.yml")
    .jobs.checks?.steps?.map((step) => step.run ?? "")
    .join("\n");
  const named = [
    ...new Set(steps?.match(/desktop\/[A-Za-z0-9_./-]+\.[a-z]+/g) ?? []),
  ];
  expect(named).toContain("desktop/src-tauri/src/main.rs");
  expect(named).toContain("desktop/src-tauri/capabilities/default.json");
  const readHere = [
    ...named,
    "desktop/src/UpdateOffer.tsx",
    "desktop/src/UpdateOffer.test.tsx",
    "desktop/scripts/signed-build.ts",
    "desktop/scripts/test-windows-signing.ps1",
    "desktop/onepassword-helper/main.go",
    "desktop/src-tauri/Entitlements.plist",
    "desktop/src-tauri/Cargo.lock",
    "desktop/package.json",
    "desktop/bun.lock",
  ];
  // The app's own source: Desktop CI builds and tests it, and nothing here reads it.
  const source = [
    "desktop/src/App.tsx",
    "desktop/src/styles.css",
    "desktop/src-tauri/src/setup.rs",
    "desktop/src-tauri/tests/setup.rs",
  ];
  for (const [name, paths] of Object.entries(filters)) {
    for (const path of readHere) {
      expect({ name, path, watched: watched(paths, path) }).toEqual({
        name,
        path,
        watched: true,
      });
    }
    for (const path of source) {
      expect({ name, path, watched: watched(paths, path) }).toEqual({
        name,
        path,
        watched: false,
      });
    }
  }
});

test("the windows-signing label signs any desktop pull request's build, source-only ones too", () => {
  // A path filter applies to the `labeled` event as well, so a filter that left out the app's source
  // would stop the label from starting a signed build of a pull request that changes only it
  // (docs/windows-signing.md).
  const windows = Bun.YAML.parse(
    read(".github/workflows/desktop-signing.yml"),
  ) as { on: { pull_request: { types: string[]; paths: string[] } } };
  expect(windows.on.pull_request.types).toContain("labeled");
  for (const path of [
    "desktop/src/App.tsx",
    "desktop/src-tauri/src/setup.rs",
    "desktop/src-tauri/src/main.rs",
  ]) {
    expect({
      path,
      watched: watched(windows.on.pull_request.paths, path),
    }).toEqual({
      path,
      watched: true,
    });
  }
});

/**
 * Every job that hands minisign the updater key installs it with scripts/install-minisign.sh, the upstream
 * release pinned by SHA-256, and that script refuses any other bytes (run here with a curl that
 * serves them).
 */
test("a job that holds the updater key installs minisign only pinned and hash-checked", () => {
  let holders = 0;
  for (const file of readdirSync(join(root, ".github/workflows"))) {
    if (!/\.ya?ml$/.test(file)) continue;
    for (const [name, job] of Object.entries(
      workflow(`.github/workflows/${file}`).jobs ?? {},
    )) {
      if (!JSON.stringify(job).includes("secrets.TAURI_SIGNING_PRIVATE_KEY }}"))
        continue;
      const runs = (job.steps ?? []).map((step) => step.run ?? "");
      if (!runs.some((run) => run.includes("minisign"))) continue;
      holders += 1;
      for (const run of runs)
        expect(run, `${file} ${name}`).not.toMatch(
          /(brew|apt-get|apt) install[^\n]*minisign/,
        );
      expect(
        runs.some((run) => run.includes("bash scripts/install-minisign.sh")),
        `${file} ${name}`,
      ).toBe(true);
    }
  }
  // Desktop macOS signing's sign and Desktop Windows signing's sign-update.
  expect(holders).toBeGreaterThanOrEqual(2);

  // The script runs on the Linux and macOS signing runners; this file runs on Windows too.
  if (process.platform === "win32") return;
  const temp = mkdtempSync(join(tmpdir(), "install-minisign-"));
  try {
    const bin = join(temp, "bin");
    mkdirSync(bin);
    // curl: writes other bytes to its --output.
    writeFileSync(
      join(bin, "curl"),
      '#!/bin/bash\nwhile [ $# -gt 0 ]; do [ "$1" = --output ] && printf "not minisign" > "$2"; shift; done\n',
      { mode: 0o755 },
    );
    const proc = Bun.spawnSync(
      ["bash", join(root, "scripts/install-minisign.sh"), join(temp, "out")],
      {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          GITHUB_PATH: join(temp, "path"),
        },
      },
    );
    expect(proc.exitCode).toBe(1);
    expect(proc.stderr.toString()).toContain("not the pinned");
    expect(existsSync(join(temp, "out/minisign"))).toBe(false);
    expect(existsSync(join(temp, "path"))).toBe(false);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
