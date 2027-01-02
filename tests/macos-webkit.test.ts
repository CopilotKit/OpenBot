import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// These fixtures start Bun subprocesses. Keep the repository minimum for process tests.
setDefaultTimeout(15_000);

const root = resolve(import.meta.dir, "..");
const preload = join(root, "tests/support/browser-guest-preload.ts");
const refused = "Browser execution on macOS is blocked";
const optIn = ["OPENBOT", "APP", "BROWSER"].join("_");

for (const cwd of [".", "app", "desktop", "extension"]) {
  test(`${cwd} refuses opted-in browsers before any other test preload`, () => {
    const config = join(root, cwd, "bunfig.toml");
    const parsed = Bun.TOML.parse(readFileSync(config, "utf8")) as {
      test: { preload: string[] };
    };
    expect(resolve(dirname(config), parsed.test.preload[0]!)).toBe(preload);
  });
}

function simulateMac(code: string, flags: Record<string, string> = {}) {
  const scratch = mkdtempSync("/tmp/openbot-mac-route-");
  try {
    const entry = join(scratch, "probe.test.ts");
    writeFileSync(
      entry,
      `
Object.defineProperty(process, "platform", { value: "darwin" });
const policy = await import(${JSON.stringify(join(root, "scripts/local-browser/policy.ts"))});
const preload = ${JSON.stringify(preload)};
const { test } = await import("bun:test");
test("inert Mac probe", async () => {
${code}
});
`,
    );
    const result = Bun.spawnSync(
      [process.execPath, "test", "--no-env-file", entry],
      {
        cwd: scratch,
        env: { HOME: scratch, PATH: "/usr/bin:/bin", ...flags },
        stderr: "pipe",
        stdout: "pipe",
        timeout: 10_000,
      },
    );
    return {
      status: result.exitCode,
      message: result.stdout.toString() + result.stderr.toString(),
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

test("Mac opt-in is refused before loading Playwright, also with CI and local guest flags", () => {
  const result = simulateMac(
    `
Bun.plugin({name: "inert", setup(build) {
  build.onResolve({filter: /^playwright-core$/}, () => {
    throw new Error("Playwright loaded before refusal");
  });
}});
await import(preload);
`,
    { CI: "true", OPENBOT_LOCAL_BROWSER: "1", [optIn]: "1" },
  );
  expect(result.status).toBe(1);
  expect(result.message).toContain(refused);
  expect(result.message).not.toContain("Playwright loaded before refusal");
});

test("the preload also blocks unmarked Playwright and executable paths", () => {
  const result = simulateMac(`
const playwright = await import(${JSON.stringify(require.resolve("playwright-core"))});
const actions = ["launch", "launchServer", "launchPersistentContext", "connect",
  "connectOverCDP", "executablePath"];
for (const type of [playwright.chromium, playwright.firefox, playwright.webkit]) {
  for (const action of actions) {
    type[action] = () => { throw new Error("original reached"); };
  }
}
await import(preload);
for (const type of [playwright.chromium, playwright.firefox, playwright.webkit]) {
  for (const action of actions) {
    try {
      type[action]();
      throw new Error("unexpected success");
    } catch (error) {
      if (error.message !== policy.macBrowserRefusal) throw error;
      console.log("refused");
    }
  }
}
`);
  if (result.status !== 0) throw new Error(result.message);
  expect(result.message.match(/^refused$/gm)).toHaveLength(18);
});

test("a browser launch from a nested cwd refuses before reaching its factory", () => {
  const result = simulateMac(`
const { launchBrowserEngines } = await import(${JSON.stringify(join(root, "app/tests/browser-engines.ts"))});
const factory = { launch() { throw new Error("factory reached"); } };
await launchBrowserEngines({ chromium: factory, webkit: factory }, "chromium", []);
`);
  expect(result.status).toBe(1);
  expect(result.message).toContain(refused);
  expect(result.message).not.toContain("factory reached");
});

test("Learning setup and the direct Recorder launcher refuse before credentials or profiles", () => {
  const result = simulateMac(`
const paths = ${JSON.stringify([
    join(root, "scripts/setup-learning.ts"),
    join(root, "scripts/self-hosted-learning.ts"),
    join(root, "extension/tests/support/devtools.ts"),
  ])};
const [{ setupLearning }, { setupSelfHostedLearning }, { launchChromium }] =
  await Promise.all(paths.map((path) => import(path)));
const calls = [
  () => setupLearning({ directory: "/does-not-exist" }),
  () => setupSelfHostedLearning({ apiUrl: "invalid", selectProject() { throw Error("prompt"); } }),
  () => launchChromium("/does-not-exist"),
];
for (const call of calls) {
  try {
    await call();
    throw new Error("unexpected success");
  } catch (error) {
    if (error.message !== policy.macBrowserRefusal) throw error;
    console.log("refused");
  }
}
`);
  if (result.status !== 0) throw new Error(result.message);
  expect(result.message.match(/^refused$/gm)).toEqual([
    "refused",
    "refused",
    "refused",
  ]);
});

test("the date-bomb browser dry run fails before spawning its clock probes", () => {
  const scratch = mkdtempSync("/tmp/openbot-date-route-");
  try {
    const mac = join(scratch, "platform.ts");
    writeFileSync(
      mac,
      `
Object.defineProperty(process, "platform", { value: "darwin" });
Bun.spawn = () => { throw new Error("spawn reached"); };
`,
    );
    const dateBomb = join(root, "scripts/date-bomb.ts");
    for (const args of [
      ["probe", "--browser", "--dry-run"],
      [
        "run",
        "--probe",
        "--",
        "bun",
        dateBomb,
        "probe",
        "--browser",
        "--dry-run",
      ],
    ]) {
      const result = Bun.spawnSync(
        [
          process.execPath,
          "--no-env-file",
          "--preload",
          mac,
          dateBomb,
          ...args,
        ],
        {
          cwd: scratch,
          env: { HOME: scratch, PATH: "/usr/bin:/bin" },
          timeout: 10_000,
        },
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain(refused);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
